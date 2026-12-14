import { lstat, open, opendir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { safeDirectory } from '../storage/files.mts';
import { postgresOwnerScope } from '../postgres/owner-scope.mts';
import { withPostgresRuntimeScope } from '../postgres/async-transaction.mts';

const FILE = '.display-turn-order.sqlite';
const APP_ID = 0x4f544944;
const messageFilename = /^[A-Za-z0-9_-]{1,48}\.json$/u;
const failed = (code: string) => Object.assign(new Error(code), { code });
const codeOf = (error: unknown) => (error as { code?: unknown } | null)?.code;

type Scope = {
  directory: string;
  projectId: string;
  conversationId: string;
  postgres?: { workspace: string; connectionString: string };
};
type Turn = { name: string; written: bigint };
type WindowOptions = {
  limit: number;
  before?: string;
  through?: string;
  exclude?: string;
};
type IndexWindow = {
  first?: Turn;
  last?: Turn;
  newestFirst: Turn[];
  hasOlder: boolean;
  // Internal counters for the storage contract; not an HTTP response field.
  examined: { enumeratedEntries: number; windowKeys: number };
};

async function fileIdentity(filename: string, optional = false) {
  try {
    const stat = await lstat(filename, { bigint: true });
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n)
      throw failed('CONVERSATION_INDEX_UNSAFE');
    return stat.dev + ':' + stat.ino;
  } catch (error) {
    if (optional && codeOf(error) === 'ENOENT') return undefined;
    throw error;
  }
}

async function directoryStamp(directory: string) {
  const stat = await lstat(directory, { bigint: true });
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw failed('CONVERSATION_INDEX_UNSAFE');
  return [stat.dev, stat.ino, stat.mtimeNs, stat.ctimeNs].join(':');
}

function busy(error: unknown) {
  const number = (error as { errcode?: unknown } | null)?.errcode;
  return typeof number === 'number' && ((number & 255) === 5 || (number & 255) === 6);
}

async function begin(db: DatabaseSync) {
  const end = performance.now() + 2500;
  for (;;) {
    try {
      db.exec('BEGIN IMMEDIATE');
      return;
    } catch (error) {
      if (!busy(error)) throw error;
      if (performance.now() >= end) throw failed('CONVERSATION_INDEX_BUSY');
      // Never block the Web event loop while another writer is fsyncing a turn.
      await delay(15);
    }
  }
}

function verifySchema(db: DatabaseSync, scope: Scope) {
  const app = db.prepare('PRAGMA application_id').get()?.application_id;
  const version = db.prepare('PRAGMA user_version').get()?.user_version;
  if (app === 0 && version === 0) {
    if (db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get())
      throw failed('CONVERSATION_INDEX_SCHEMA');
    db.exec(`
      CREATE TABLE identity (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1), project TEXT NOT NULL,
        conversation TEXT NOT NULL, stamp TEXT
      ) STRICT;
      CREATE TABLE turns (name TEXT PRIMARY KEY, written INTEGER NOT NULL) STRICT;
      CREATE INDEX turn_order ON turns(written, name);
      PRAGMA application_id=${APP_ID};
      PRAGMA user_version=1;
    `);
    db.prepare('INSERT INTO identity VALUES(1,?,?,NULL)').run(
      scope.projectId,
      scope.conversationId
    );
  } else if (app !== APP_ID || version !== 1) throw failed('CONVERSATION_INDEX_SCHEMA');
  const identity = db.prepare('SELECT project,conversation FROM identity WHERE singleton=1').get();
  if (identity?.project !== scope.projectId || identity.conversation !== scope.conversationId)
    throw failed('CONVERSATION_INDEX_SCOPE');
}

async function withIndex<T>(
  scope: Scope,
  work: (db: DatabaseSync, messages: string) => Promise<T>
): Promise<T> {
  const root = await safeDirectory(scope.directory);
  const messages = await safeDirectory(join(root, 'messages'));
  const filename = join(root, FILE);
  let existing = await fileIdentity(filename, true);
  if (existing === undefined) {
    try {
      const handle = await open(filename, 'wx', 0o600);
      await handle.close();
    } catch (error) {
      if (codeOf(error) !== 'EEXIST') throw error;
    }
    existing = await fileIdentity(filename);
  }
  for (const suffix of ['-journal', '-wal', '-shm']) await fileIdentity(filename + suffix, true);
  const db = new DatabaseSync(filename);
  let inTransaction = false;
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=0');
    if ((await fileIdentity(filename)) !== existing) throw failed('CONVERSATION_INDEX_UNSAFE');
    await begin(db);
    inTransaction = true;
    verifySchema(db, scope);
    const result = await work(db, messages);
    db.exec('COMMIT');
    inTransaction = false;
    return result;
  } finally {
    try {
      if (inTransaction) db.exec('ROLLBACK');
    } finally {
      db.close();
    }
  }
}

const currentStamp = (db: DatabaseSync) =>
  db.prepare('SELECT stamp FROM identity WHERE singleton=1').get()?.stamp;

const saveStamp = (db: DatabaseSync, stamp: string) =>
  db.prepare('UPDATE identity SET stamp=? WHERE singleton=1').run(stamp);

async function readNativeTurn(directory: string, name: string): Promise<Turn | undefined> {
  try {
    const stat = await lstat(join(directory, name), { bigint: true });
    return stat.isFile() && !stat.isSymbolicLink() ? { name, written: stat.mtimeNs } : undefined;
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return undefined;
    throw error;
  }
}

async function scanTurns(
  directory: string,
  initial: string,
  receive: (turn: Turn) => void
): Promise<number> {
  const directoryEntries = await opendir(directory);
  let enumerated = 0;
  for await (const entry of directoryEntries) {
    enumerated++;
    if (!entry.isFile() || !messageFilename.test(entry.name)) continue;
    const turn = await readNativeTurn(directory, entry.name);
    if (turn) receive(turn);
  }
  if ((await directoryStamp(directory)) !== initial)
    throw failed('CONVERSATION_INDEX_SOURCE_CHANGED');
  return enumerated;
}

async function rebuildIfNeeded(db: DatabaseSync, directory: string): Promise<number> {
  const initial = await directoryStamp(directory);
  if (currentStamp(db) === initial) return 0;
  db.exec('DELETE FROM turns');
  const insert = db.prepare('INSERT INTO turns VALUES(?,?)');
  const enumerated = await scanTurns(directory, initial, (turn) =>
    insert.run(turn.name, turn.written)
  );
  saveStamp(db, initial);
  return enumerated;
}

// PostgreSQL projects promise not to create local databases. Cache only
// ordering metadata from their original immutable intent files, never bodies
// or authorization. With a cold process (or an external publisher), rebuild at
// most once for a stable directory identity; a hot page is a binary seek.
type MemoryOrder = { stamp: string; rows: Turn[]; byName: Map<string, Turn> };
const postgresOrder = new Map<string, MemoryOrder>();
type Rebuild = {
  stamp: string;
  result: Promise<{ order: MemoryOrder; enumeratedEntries: number }>;
};
const postgresRebuilds = new Map<string, Rebuild>();
const MAX_CACHE_CONVERSATIONS = 16;
const MAX_CACHE_KEYS = 50_000;
let cachedKeys = 0;

function compareTurns(a: Turn, b: Turn) {
  return a.written < b.written
    ? -1
    : a.written > b.written
      ? 1
      : a.name < b.name
        ? -1
        : a.name > b.name
          ? 1
          : 0;
}

function lowerBound(rows: readonly Turn[], cursor: Turn, inclusive = false) {
  let left = 0;
  let right = rows.length;
  while (left < right) {
    const mid = (left + right) >>> 1;
    const comparison = compareTurns(rows[mid]!, cursor);
    if (comparison < 0 || (inclusive && comparison === 0)) left = mid + 1;
    else right = mid;
  }
  return left;
}

function forgetMemoryOrder(key: string) {
  const prior = postgresOrder.get(key);
  if (!prior) return;
  cachedKeys -= prior.rows.length;
  postgresOrder.delete(key);
}

function rememberMemoryOrder(key: string, order: MemoryOrder) {
  forgetMemoryOrder(key);
  if (order.rows.length > MAX_CACHE_KEYS) return;
  while (
    postgresOrder.size >= MAX_CACHE_CONVERSATIONS ||
    cachedKeys + order.rows.length > MAX_CACHE_KEYS
  ) {
    const oldest = postgresOrder.keys().next();
    if (oldest.done) break;
    forgetMemoryOrder(oldest.value);
  }
  cachedKeys += order.rows.length;
  postgresOrder.set(key, order);
}

async function memoryLocation(scope: Scope) {
  if (scope.postgres?.workspace !== scope.projectId) throw failed('CONVERSATION_INDEX_SCOPE');
  const root = await safeDirectory(scope.directory);
  const directory = await safeDirectory(join(root, 'messages'));
  return { directory, key: JSON.stringify([root, scope.projectId, scope.conversationId]) };
}

async function memoryOrder(directory: string, key: string, stamp: string) {
  const cached = postgresOrder.get(key);
  if (cached?.stamp === stamp) {
    rememberMemoryOrder(key, cached);
    return { order: cached, enumeratedEntries: 0 };
  }
  const current = postgresRebuilds.get(key);
  if (current?.stamp === stamp)
    return { order: (await current.result).order, enumeratedEntries: 0 };
  const rebuild = {
    stamp,
    result: (async () => {
      const rows: Turn[] = [];
      const enumeratedEntries = await scanTurns(directory, stamp, (turn) => rows.push(turn));
      rows.sort(compareTurns);
      const order = { stamp, rows, byName: new Map(rows.map((turn) => [turn.name, turn])) };
      return { order, enumeratedEntries };
    })()
  };
  postgresRebuilds.set(key, rebuild);
  try {
    const result = await rebuild.result;
    if (postgresRebuilds.get(key) === rebuild) rememberMemoryOrder(key, result.order);
    return result;
  } finally {
    if (postgresRebuilds.get(key) === rebuild) postgresRebuilds.delete(key);
  }
}

async function readPostgresWindow(scope: Scope, options: WindowOptions): Promise<IndexWindow> {
  const { directory, key } = await memoryLocation(scope);
  const { order, enumeratedEntries } = await memoryOrder(
    directory,
    key,
    await directoryStamp(directory)
  );
  const { limit, before, through, exclude } = options;
  const cursorName = before ?? through;
  const cursor = cursorName ? order.byName.get(cursorName) : undefined;
  if (cursorName && !cursor) throw failed('CONVERSATION_CURSOR_NOT_FOUND');
  const { rows } = order;
  const boundary = cursor ? lowerBound(rows, cursor, through !== undefined) : rows.length;
  const first = rows[0];
  const last = rows.at(-1);
  const newestFirst: Turn[] = [];
  for (let i = boundary - 1; i >= 0 && newestFirst.length <= limit; i--) {
    const entry = rows[i]!;
    if (entry.name !== exclude) newestFirst.push(entry);
  }
  if (cursor && (await readNativeTurn(directory, cursor.name))?.written !== cursor.written)
    throw failed('CONVERSATION_CURSOR_NOT_FOUND');
  return {
    first,
    last,
    newestFirst: newestFirst.slice(0, limit),
    hasOlder: newestFirst.length > limit,
    examined: { enumeratedEntries, windowKeys: newestFirst.length }
  };
}

async function publishPostgresTurn(scope: Scope, name: string, publish: () => Promise<void>) {
  const { directory, key } = await memoryLocation(scope);
  const postgres = scope.postgres!;
  const coordination = postgresOwnerScope(
    { workspace: postgres.workspace, namespace: scope.conversationId },
    'conversation-turn-order'
  );
  // All upgraded PG publishers share this existing native lock. Only the
  // immutable filesystem publication is inside; no scan, model or Session
  // call can retain the lock. If ACK is lost, the original can be read back
  // and a later read derives the cache from the changed directory stamp.
  await withPostgresRuntimeScope(postgres.connectionString, { scope: coordination }, async () => {
    const stamp = await directoryStamp(directory);
    await publish();
    const before = postgresOrder.get(key);
    if (before?.stamp !== stamp) return;
    const turn = await readNativeTurn(directory, name);
    if (!turn) throw failed('CONVERSATION_INDEX_SOURCE_CHANGED');
    const currentStamp = await directoryStamp(directory);
    // Another reader may already have rebuilt while our file was written.
    if (postgresOrder.get(key) !== before) return;
    forgetMemoryOrder(key);
    const old = before.byName.get(name);
    if (old) before.rows.splice(lowerBound(before.rows, old), 1);
    before.rows.splice(lowerBound(before.rows, turn), 0, turn);
    before.byName.set(name, turn);
    before.stamp = currentStamp;
    rememberMemoryOrder(key, before);
  });
}

function readsBigInt(statement: StatementSync) {
  statement.setReadBigInts(true);
  return statement;
}

function checkedTurn(value: Record<string, unknown> | undefined): Turn | undefined {
  if (value === undefined) return undefined;
  if (
    typeof value.name !== 'string' ||
    !messageFilename.test(value.name) ||
    typeof value.written !== 'bigint'
  )
    throw failed('CONVERSATION_INDEX_CORRUPT');
  return { name: value.name, written: value.written };
}

// This derived index never confers visibility or authority; the caller opens and
// verifies the original immutable intent for every result before using its body.
export async function readTurnIndex(scope: Scope, options: WindowOptions): Promise<IndexWindow> {
  const { limit, before, through, exclude } = options;
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 50 ||
    (before && through) ||
    [before, through, exclude].some((name) => name !== undefined && !messageFilename.test(name))
  )
    throw failed('CONVERSATION_INDEX_WINDOW');
  for (let attempt = 0; ; attempt++) {
    try {
      if (scope.postgres) return await readPostgresWindow(scope, options);
      return await withIndex(scope, async (db, directory) => {
        const enumeratedEntries = await rebuildIfNeeded(db, directory);
        const requested = before ?? through;
        let cursor;
        if (requested) {
          cursor = checkedTurn(
            readsBigInt(db.prepare('SELECT name,written FROM turns WHERE name=?')).get(requested)
          );
          if (!cursor || (await readNativeTurn(directory, requested))?.written !== cursor.written)
            throw failed('CONVERSATION_CURSOR_NOT_FOUND');
        }
        const rows = cursor
          ? readsBigInt(
              db.prepare(`SELECT name,written FROM turns WHERE (written,name) ${before ? '<' : '<='} (?,?)
              ORDER BY written DESC,name DESC LIMIT ?`)
            ).all(cursor.written, cursor.name, limit + 1)
          : exclude
            ? readsBigInt(
                db.prepare(
                  'SELECT name,written FROM turns WHERE name<>? ORDER BY written DESC,name DESC LIMIT ?'
                )
              ).all(exclude, limit + 1)
            : readsBigInt(
                db.prepare('SELECT name,written FROM turns ORDER BY written DESC,name DESC LIMIT ?')
              ).all(limit + 1);
        return {
          first: checkedTurn(
            readsBigInt(
              db.prepare('SELECT name,written FROM turns ORDER BY written,name LIMIT 1')
            ).get()
          ),
          last: checkedTurn(
            readsBigInt(
              db.prepare('SELECT name,written FROM turns ORDER BY written DESC,name DESC LIMIT 1')
            ).get()
          ),
          newestFirst: rows.slice(0, limit).map((row) => checkedTurn(row)!),
          hasOlder: rows.length > limit,
          examined: { enumeratedEntries, windowKeys: rows.length }
        };
      });
    } catch (error) {
      if (codeOf(error) !== 'CONVERSATION_INDEX_SOURCE_CHANGED' || attempt >= 2) throw error;
    }
  }
}

// All active intent publishers must use this index protocol in a warmed writable
// workspace. Durable truth is still the file; a crash before the SQL commit leaves
// the previous fingerprint, so the next reader reconstructs from original files.
export async function publishIndexedTurn(scope: Scope, name: string, publish: () => Promise<void>) {
  if (!messageFilename.test(name)) throw failed('CONVERSATION_INDEX_WINDOW');
  if (scope.postgres) return publishPostgresTurn(scope, name, publish);
  await withIndex(scope, async (db, directory) => {
    const prior = await directoryStamp(directory);
    const synchronized = currentStamp(db) === prior;
    await publish();
    const turn = await readNativeTurn(directory, name);
    if (!turn) throw failed('CONVERSATION_INDEX_SOURCE_CHANGED');
    db.prepare(
      'INSERT INTO turns VALUES(?,?) ON CONFLICT(name) DO UPDATE SET written=excluded.written'
    ).run(turn.name, turn.written);
    if (synchronized) saveStamp(db, await directoryStamp(directory));
  });
}

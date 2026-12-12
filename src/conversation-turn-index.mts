import { lstat, open, opendir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { safeDirectory } from './storage-files.mjs';

const FILE = '.display-turn-order.sqlite';
const APP_ID = 0x4f544944;
const messageFilename = /^[A-Za-z0-9_-]{1,48}\.json$/u;
const failed = (code: string) => Object.assign(new Error(code), { code });
const codeOf = (error: unknown) => (error as { code?: unknown } | null)?.code;

type Scope = { directory: string; projectId: string; conversationId: string };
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

async function rebuildIfNeeded(db: DatabaseSync, directory: string): Promise<number> {
  const initial = await directoryStamp(directory);
  if (currentStamp(db) === initial) return 0;
  db.exec('DELETE FROM turns');
  const insert = db.prepare('INSERT INTO turns VALUES(?,?)');
  const directoryEntries = await opendir(directory);
  let enumerated = 0;
  for await (const entry of directoryEntries) {
    enumerated++;
    if (!entry.isFile() || !messageFilename.test(entry.name)) continue;
    const turn = await readNativeTurn(directory, entry.name);
    if (turn) insert.run(turn.name, turn.written);
  }
  if ((await directoryStamp(directory)) !== initial)
    throw failed('CONVERSATION_INDEX_SOURCE_CHANGED');
  saveStamp(db, initial);
  return enumerated;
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

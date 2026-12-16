import { constants, lstat, open, opendir } from 'node:fs/promises';
import { join } from 'node:path';
import { safeDirectory } from '../storage/files.mts';
import { postgresOwnerScope } from '../postgres/owner-scope.mts';
import { withPostgresRuntimeScope } from '../postgres/async-transaction.mts';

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

async function directoryStamp(directory: string) {
  const stat = await lstat(directory, { bigint: true });
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw failed('CONVERSATION_INDEX_UNSAFE');
  return [stat.dev, stat.ino, stat.mtimeNs, stat.ctimeNs].join(':');
}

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
  receive: (turn: Turn) => void,
  visit?: () => void
): Promise<number> {
  const directoryEntries = await opendir(directory);
  let enumerated = 0;
  for await (const entry of directoryEntries) {
    visit?.();
    enumerated++;
    if (!entry.isFile() || !messageFilename.test(entry.name)) continue;
    const turn = await readNativeTurn(directory, entry.name);
    if (turn) receive(turn);
  }
  if ((await directoryStamp(directory)) !== initial)
    throw failed('CONVERSATION_INDEX_SOURCE_CHANGED');
  return enumerated;
}

// Ordering metadata is derived from unchanged immutable intent filenames and
// timestamps. It is never durable state or authority for a conversation body.
type MemoryOrder = { stamp: string; rows: Turn[]; byName: Map<string, Turn> };
const turnOrders = new Map<string, MemoryOrder>();
type Rebuild = {
  stamp: string;
  result: Promise<{ order: MemoryOrder; enumeratedEntries: number }>;
};
const turnRebuilds = new Map<string, Rebuild>();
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
  const prior = turnOrders.get(key);
  if (!prior) return;
  cachedKeys -= prior.rows.length;
  turnOrders.delete(key);
}

function rememberMemoryOrder(key: string, order: MemoryOrder) {
  forgetMemoryOrder(key);
  if (order.rows.length > MAX_CACHE_KEYS) return;
  while (
    turnOrders.size >= MAX_CACHE_CONVERSATIONS ||
    cachedKeys + order.rows.length > MAX_CACHE_KEYS
  ) {
    const oldest = turnOrders.keys().next();
    if (oldest.done) break;
    forgetMemoryOrder(oldest.value);
  }
  cachedKeys += order.rows.length;
  turnOrders.set(key, order);
}

// The product caller already verifies the immutable identity. The former
// local index checked the same scope; retain that check against the original
// conversation rather than trusting a cached or alternate identity.
async function verifyLocalScope(root: string, scope: Scope) {
  const handle = await open(
    join(root, 'conversation.json'),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  );
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.size < 1 || before.size > 4096)
      throw failed('CONVERSATION_INDEX_SCOPE');
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(4097), 0, 4097, 0);
    const meta = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytesRead))
    );
    if (
      bytesRead !== before.size ||
      !meta ||
      Object.keys(meta).sort().join(',') !== 'conversationId,projectId,schemaVersion' ||
      meta.schemaVersion !== 'research-conversation@1' ||
      meta.projectId !== scope.projectId ||
      meta.conversationId !== scope.conversationId
    )
      throw failed('CONVERSATION_INDEX_SCOPE');
  } finally {
    await handle.close();
  }
}

async function memoryLocation(scope: Scope) {
  if (scope.postgres && scope.postgres.workspace !== scope.projectId)
    throw failed('CONVERSATION_INDEX_SCOPE');
  const root = await safeDirectory(scope.directory);
  if (!scope.postgres) await verifyLocalScope(root, scope);
  const directory = await safeDirectory(join(root, 'messages'));
  return { directory, key: JSON.stringify([root, scope.projectId, scope.conversationId]) };
}

async function memoryOrder(directory: string, key: string, stamp: string) {
  const cached = turnOrders.get(key);
  if (cached?.stamp === stamp) {
    rememberMemoryOrder(key, cached);
    return { order: cached, enumeratedEntries: 0 };
  }
  const current = turnRebuilds.get(key);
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
  turnRebuilds.set(key, rebuild);
  try {
    const result = await rebuild.result;
    if (turnRebuilds.get(key) === rebuild) rememberMemoryOrder(key, result.order);
    return result;
  } finally {
    if (turnRebuilds.get(key) === rebuild) turnRebuilds.delete(key);
  }
}

async function readWindow(scope: Scope, options: WindowOptions): Promise<IndexWindow> {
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
    const before = turnOrders.get(key);
    if (before?.stamp !== stamp) return;
    const turn = await readNativeTurn(directory, name);
    if (!turn) throw failed('CONVERSATION_INDEX_SOURCE_CHANGED');
    const currentStamp = await directoryStamp(directory);
    // Another reader may already have rebuilt while our file was written.
    if (turnOrders.get(key) !== before) return;
    forgetMemoryOrder(key);
    const old = before.byName.get(name);
    if (old) before.rows.splice(lowerBound(before.rows, old), 1);
    before.rows.splice(lowerBound(before.rows, turn), 0, turn);
    before.byName.set(name, turn);
    before.stamp = currentStamp;
    rememberMemoryOrder(key, before);
  });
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
      return await readWindow(scope, options);
    } catch (error) {
      if (codeOf(error) !== 'CONVERSATION_INDEX_SOURCE_CHANGED' || attempt >= 2) throw error;
    }
  }
}

// A cross-conversation projection supplies one shared entry budget; it does
// not allocate another persisted index or turn an ordering key into authority.
export async function scanConversationTurnKeys(
  scope: Scope,
  visit: () => void,
  receive: (turn: Turn) => void
) {
  const { directory } = await memoryLocation(scope);
  await scanTurns(directory, await directoryStamp(directory), receive, visit);
}

// Durable truth is the immutable intent write. PostgreSQL writers may update a
// warm projection under their native scope lock. Local writers do not assume
// exclusive access: invalidate the projection and let the next read rebuild
// from the stable directory, even after an ambiguous or overlapping write.
export async function publishIndexedTurn(scope: Scope, name: string, publish: () => Promise<void>) {
  if (!messageFilename.test(name)) throw failed('CONVERSATION_INDEX_WINDOW');
  if (scope.postgres) return publishPostgresTurn(scope, name, publish);
  const { directory, key } = await memoryLocation(scope);
  try {
    await publish();
    if (!(await readNativeTurn(directory, name))) throw failed('CONVERSATION_INDEX_SOURCE_CHANGED');
  } finally {
    forgetMemoryOrder(key);
  }
}

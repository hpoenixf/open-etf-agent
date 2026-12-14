import { open, constants } from 'node:fs/promises';
import { join } from 'node:path';
import { openMemoryLibrary } from './library.mts';
import { createMemoryBindings } from './tools.mts';
import { safeDirectory } from '../storage/files.mts';
import { sha256 } from '../artifacts/source.mts';

import type { ToolIntent } from './tools.mts';
import type { MemoryIdentity } from './projection.mts';
import type { PartialMemoryEffect } from './effects.mts';
import type { MemoryReceipt } from './library.mts';
type Library = Awaited<ReturnType<typeof openMemoryLibrary>>;
type Fields = Record<string, unknown>;
type ReadMethod =
  'list' | 'search' | 'read' | 'readOptional' | 'verifyReadObservation' | 'snapshotState' | 'state';
type MutationMethod = ToolIntent['operation'];
type Method = ReadMethod | MutationMethod;
type CloseFailure = Error & { cleanupFailed: boolean; memoryEffect?: PartialMemoryEffect };
type DurableReceipt = MemoryReceipt & { operation: keyof typeof operations };
const matches = (value: unknown, pattern: RegExp): value is string =>
  typeof value === 'string' && pattern.test(value);
const schemaVersion = 'durable-memory@1';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const hash = /^[a-f0-9]{64}$/;
const token = /^[A-Za-z0-9_-]{1,100}$/;
const operations = { saved: 'save', revised: 'revise', forgotten: 'forget' } as const;
function fail(message: string): never {
  throw new Error(message);
}
const object = (value: unknown): value is Fields =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const isReceipt = (value: unknown): value is MemoryReceipt =>
  object(value) && value.kind === 'memory-write-receipt';
const exact = (value: unknown, keys: readonly string[]): value is Fields =>
  object(value) && Object.keys(value).sort().join(',') === [...keys].sort().join(',');

async function readJSON(directory: string, name: string, limit: number): Promise<unknown> {
  await safeDirectory(directory);
  const handle = await open(join(directory, name), constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > limit) fail('Unsafe or oversized Memory recovery record');
    const bytes = Buffer.alloc(limit + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > limit) fail('Oversized Memory recovery record');
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, offset)));
  } finally {
    await handle.close();
  }
}

function selectedIntents(intents: unknown, libraryId: string): ToolIntent[] {
  if (!Array.isArray(intents) || intents.length > 16) fail('Invalid selected Memory intents');
  const seen = new Set<string>();
  return intents
    .map((value: unknown) => {
      if (!object(value)) fail('Invalid selected Memory intent identity');
      const keys = ['explicit', 'libraryId', 'operation', 'intentId', 'origin'];
      if (value?.operation !== 'forget') keys.push('approvedTextHash');
      if (value?.operation !== 'save') keys.push('entryId', 'expectedRevision');
      if (
        !exact(value, keys) ||
        value.explicit !== true ||
        value.libraryId !== libraryId ||
        typeof value.operation !== 'string' ||
        !['save', 'revise', 'forget'].includes(value.operation) ||
        !matches(value.intentId, token) ||
        !matches(value.origin, token) ||
        seen.has(value.intentId)
      )
        fail('Invalid selected Memory intent identity');
      if (value.operation !== 'forget' && !matches(value.approvedTextHash, hash))
        fail('Invalid selected Memory content identity');
      if (
        value.operation !== 'save' &&
        (!matches(value.entryId, uuid) ||
          typeof value.expectedRevision !== 'number' ||
          !Number.isSafeInteger(value.expectedRevision) ||
          value.expectedRevision < 1)
      )
        fail('Invalid selected Memory revision identity');
      seen.add(value.intentId);
      // Explicit ordering makes the authority digest independent of object insertion order.
      return Object.fromEntries(keys.map((key) => [key, value[key]])) as Fields & ToolIntent;
    })
    .sort((a, b) => (a.intentId < b.intentId ? -1 : a.intentId > b.intentId ? 1 : 0));
}

// This adapter owns a write handle only during one original Memory operation. It
// neither repairs a prior writer lock nor invents a successful mid-write result.
export async function openDurableMemory(options: {
  directory: string;
  intents?: readonly unknown[];
}) {
  let { directory, intents = [] } = options ?? {};
  if (typeof directory !== 'string' || !directory || !Array.isArray(intents) || intents.length > 16)
    fail('Explicit Memory directory and bounded intents required');
  let initial: Library;
  try {
    initial = await openMemoryLibrary({ directory });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    initial = await openMemoryLibrary({ directory, writable: true });
  }
  const libraryId = initial.libraryId;
  await initial.close();
  directory = await safeDirectory(directory);
  const approved = selectedIntents(intents, libraryId);
  const intentDigest = sha256(JSON.stringify(approved));

  async function operation<K extends Method>(
    method: K,
    args: Parameters<Library[K]>
  ): Promise<Awaited<ReturnType<Library[K]>>> {
    const writable = ['save', 'revise', 'forget'].includes(method);
    const library = await openMemoryLibrary({ directory, writable });
    type Result = Awaited<ReturnType<Library[K]>>;
    let result: Result | undefined;
    let error: unknown;
    try {
      if (library.libraryId !== libraryId) fail('Memory recovery library identity changed');
      // Bind one call to the handle acquired for this operation, with the
      // argument and result types of precisely that selected method.
      const invoke = library[method] as (...values: Parameters<Library[K]>) => Promise<Result>;
      result = await invoke.apply(library, args);
    } catch (caught) {
      error = caught;
    }
    try {
      await library.close();
    } catch {
      if (!error)
        error = Object.assign(new Error('Memory owner close failed'), {
          code: 'MEMORY_OWNER_CLOSE_FAILED'
        });
      const failure = error as CloseFailure;
      failure.cleanupFailed = true;
      if (isReceipt(result)) {
        const receipt = result;
        failure.memoryEffect = {
          kind: 'memory-partial-effect',
          libraryId,
          intentId: receipt.intentId,
          entryId: receipt.id,
          revision: receipt.revision,
          intentConsumed: true,
          revisionPublished: true
        };
      }
    }
    if (error) throw error;
    return result as Result;
  }
  const bind =
    <K extends Method>(method: K) =>
    (...args: Parameters<Library[K]>) =>
      operation(method, args);
  const facade = Object.freeze({
    libraryId,
    list: bind('list'),
    search: bind('search'),
    read: bind('read'),
    readOptional: bind('readOptional'),
    verifyReadObservation: bind('verifyReadObservation'),
    snapshotState: bind('snapshotState'),
    state: bind('state'),
    save: bind('save'),
    revise: bind('revise'),
    forget: bind('forget')
  });

  async function state(ref: string | MemoryIdentity) {
    if (typeof ref === 'object' && ref) {
      if (ref.libraryId !== libraryId) fail('Memory recovery state library scope mismatch');
      ref = ref.id;
    }
    return facade.state(ref);
  }

  async function verifyReceipt(input: unknown) {
    const keys = [
      'kind',
      'libraryId',
      'id',
      'revision',
      'sha256',
      'operation',
      'intentId',
      'recordHash'
    ];
    if (
      !exact(input, keys) ||
      input.kind !== 'memory-write-receipt' ||
      input.libraryId !== libraryId ||
      !matches(input.id, uuid) ||
      typeof input.revision !== 'number' ||
      !Number.isSafeInteger(input.revision) ||
      input.revision < 1 ||
      typeof input.operation !== 'string' ||
      !Object.hasOwn(operations, input.operation) ||
      !matches(input.intentId, token) ||
      !matches(input.recordHash, hash) ||
      (input.operation === 'forgotten' ? input.sha256 !== null : !matches(input.sha256, hash))
    )
      fail('Invalid Memory recovery receipt identity');
    const receipt = structuredClone(input) as Fields & DurableReceipt;
    const operationName = operations[receipt.operation];
    const current = await facade.state(receipt.id);
    if (
      current.revision < receipt.revision ||
      (current.revision === receipt.revision &&
        (!('recordHash' in current) ||
          current.recordHash !== receipt.recordHash ||
          current.sha256 !== receipt.sha256 ||
          current.active !== (operationName !== 'forget')))
    )
      fail('Memory receipt revision is not committed in current index');
    const records = await safeDirectory(join(directory, 'entries', receipt.id));
    const record = await readJSON(records, receipt.revision + '.json', 16384);
    if (!object(record)) fail('Memory recovery record hash or receipt identity mismatch');
    const recordKeys = [
      'kind',
      'libraryId',
      'id',
      'revision',
      'provenance',
      ...(operationName === 'forget' ? [] : ['text', 'sha256']),
      ...(record.pinned === true && operationName === 'revise' ? ['pinned'] : [])
    ];
    if (
      !exact(record, recordKeys) ||
      sha256(JSON.stringify(record)) !== receipt.recordHash ||
      record.kind !== (operationName === 'forget' ? 'memory-tombstone' : 'memory-entry') ||
      record.libraryId !== libraryId ||
      record.id !== receipt.id ||
      record.revision !== receipt.revision ||
      !exact(record.provenance, ['intentId', 'origin', 'operation']) ||
      record.provenance.intentId !== receipt.intentId ||
      record.provenance.operation !== operationName ||
      !matches(record.provenance.origin, token)
    )
      fail('Memory recovery record hash or receipt identity mismatch');
    if (
      operationName !== 'forget' &&
      (typeof record.text !== 'string' ||
        !record.text.trim() ||
        Buffer.byteLength(record.text) > 8000 ||
        sha256(record.text) !== receipt.sha256 ||
        record.sha256 !== receipt.sha256)
    )
      fail('Memory recovery content hash mismatch');
    const reservation = await readJSON(
      join(directory, 'intents'),
      sha256(receipt.intentId) + '.json',
      16384
    );
    if (!exact(reservation, ['libraryId', 'intent']) || reservation.libraryId !== libraryId)
      fail('Memory recovery intent library mismatch');
    const [intent] = selectedIntents([reservation.intent], libraryId);
    if (
      intent.intentId !== receipt.intentId ||
      intent.operation !== operationName ||
      intent.origin !== record.provenance.origin ||
      (operationName !== 'forget' && intent.approvedTextHash !== receipt.sha256) ||
      (operationName === 'save'
        ? receipt.revision !== 1
        : intent.entryId !== receipt.id || (intent.expectedRevision ?? -1) + 1 !== receipt.revision)
    )
      fail('Memory recovery receipt intent mismatch');
    // Return only the original acknowledgement, never a historical text payload.
    return receipt;
  }
  async function snapshotCurrentness() {
    const snapshot = new Map((await facade.snapshotState()).map((entry) => [entry.id, entry]));
    return (ref: MemoryIdentity) =>
      ref.libraryId === libraryId ? (snapshot.get(ref.id) ?? null) : null;
  }
  const extensions = createMemoryBindings({ library: facade, intents: approved }).map((binding) =>
    Object.freeze(binding.memoryEffect ? { ...binding, verifyResult: verifyReceipt } : binding)
  );
  return Object.freeze({
    schemaVersion,
    libraryId,
    intentDigest,
    binding: Object.freeze({ schemaVersion, libraryId }),
    extensions: Object.freeze(extensions),
    state,
    snapshotCurrentness,
    verifyReceipt
  });
}

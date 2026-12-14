import { open, constants, lstat, rename, unlink, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { safeDirectory, ensureSafeDirectory, publishImmutable } from '../storage/files.mts';
import { sha256 } from '../artifacts/source.mts';

import type { FileHandle } from 'node:fs/promises';
import type { Stats } from 'node:fs';
import type { PartialMemoryEffect } from './effects.mts';
type Fields = Record<string, unknown>;
type MutationName = 'save' | 'revise' | 'forget' | 'pin' | 'unpin' | 'pause' | 'restore';
type ResultName = 'saved' | 'revised' | 'forgotten' | 'pinned' | 'unpinned' | 'paused' | 'restored';
export type MemoryRevision = { id: string; revision: number; sha256: string };
interface IndexEntry {
  id: string;
  revision: number;
  active: boolean;
  sha256: string | null;
  recordHash: string;
  pinned?: true;
  pausedFrom?: string;
}
interface Index {
  schemaVersion: 'explicit-memory@1';
  libraryId: string;
  entries: IndexEntry[];
}
interface MemoryEntry extends MemoryRevision {
  kind: 'memory-entry';
  libraryId: string;
  text: string;
  pinned?: true;
  provenance: unknown;
}
export interface MemoryReceipt {
  kind: 'memory-write-receipt';
  libraryId: string;
  id: string;
  revision: number;
  sha256: string | null;
  operation: ResultName;
  intentId: string;
  recordHash: string;
}
type MutationOptions = { intent: unknown; signal?: AbortSignal };
type PartialError = Error & {
  partialPaths: string[];
  intentConsumed: true;
  memoryEffect: PartialMemoryEffect;
};
const object = (value: unknown): value is Fields =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const idString = (v: unknown): v is string => typeof v === 'string' && idPattern.test(v);
const digest = (v: unknown): v is string => typeof v === 'string' && hashPattern.test(v);
const positive = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;
function fail(message: string): never {
  throw new Error(message);
}
const idPattern = /^[a-f0-9-]{36}$/;
const hashPattern = /^[a-f0-9]{64}$/;
async function readJSON(path: string, limit = 131072): Promise<unknown> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > limit) fail('Unsafe or oversized Memory file');
    const bytes = Buffer.alloc(limit + 1);
    let at = 0;
    while (at < bytes.length) {
      const { bytesRead } = await handle.read(bytes, at, bytes.length - at);
      if (!bytesRead) break;
      at += bytesRead;
    }
    if (at > limit) fail('Oversized Memory file');
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, at)));
  } finally {
    await handle.close();
  }
}
async function replaceIndex(directory: string, index: Index) {
  await safeDirectory(directory);
  const target = join(directory, 'memory-index.json');
  try {
    const stat = await lstat(target);
    if (!stat.isFile() || stat.isSymbolicLink()) fail('Unsafe Memory index');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const temp = join(directory, '.index-' + randomUUID());
  let file;
  try {
    file = await open(temp, 'wx', 0o600);
    await file.writeFile(JSON.stringify(index) + '\n');
    await file.sync();
    await file.close();
    file = null;
    await rename(temp, target);
  } finally {
    await file?.close().catch(() => {});
    await unlink(temp).catch(() => {});
  }
}
function validateIndex(index: unknown): Index {
  if (
    !object(index) ||
    index.schemaVersion !== 'explicit-memory@1' ||
    !idString(index.libraryId) ||
    !Array.isArray(index.entries) ||
    index.entries.length > 64
  )
    fail('Corrupt Memory index');
  const seen = new Set<string>();
  for (const item of index.entries as unknown[]) {
    if (
      !object(item) ||
      !idString(item.id) ||
      seen.has(item.id) ||
      !positive(item.revision) ||
      typeof item.active !== 'boolean' ||
      !digest(item.recordHash) ||
      !(item.sha256 === null || digest(item.sha256))
    )
      fail('Corrupt Memory entry identity');
    if (item.pinned !== undefined && (item.active !== true || item.pinned !== true))
      fail('Corrupt pinned Memory identity');
    if (
      item.pausedFrom !== undefined &&
      (item.active !== false ||
        item.sha256 !== null ||
        item.revision < 2 ||
        !digest(item.pausedFrom))
    )
      fail('Corrupt paused Memory identity');
    seen.add(item.id);
  }
  return index as Fields & Index;
}
function candidateText(value: unknown) {
  if (
    !object(value) ||
    Object.keys(value).join(',') !== 'text' ||
    typeof value.text !== 'string' ||
    !value.text.trim() ||
    Buffer.byteLength(value.text) > 8000
  )
    fail('Invalid Memory text');
  if (
    /\b(password|passwd|api[_ -]?key|secret[_ -]?key|access[_ -]?token)\s*[:=]/i.test(value.text) ||
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(value.text)
  )
    fail('Sensitive Memory value refused');
  return value.text;
}
export async function openMemoryLibrary(options: { directory: string; writable?: boolean }) {
  const { directory: location, writable = false } = options ?? {};
  if (typeof location !== 'string' || !location) fail('Explicit Memory directory required');
  const directory: string = await (writable
    ? ensureSafeDirectory(location)
    : safeDirectory(location));
  let lock: FileHandle | null = null;
  let lockIdentity: Stats | undefined;
  const token = randomUUID();
  let index: Index;
  let closed = false;
  let closing = false;
  let queue: Promise<unknown> = Promise.resolve();
  async function release() {
    if (!lock) return;
    await lock.close();
    lock = null;
    await safeDirectory(directory);
    const current = await lstat(join(directory, '.writer.lock')).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (
      current?.isFile() &&
      !current.isSymbolicLink() &&
      lockIdentity &&
      current.dev === lockIdentity.dev &&
      current.ino === lockIdentity.ino
    )
      await unlink(join(directory, '.writer.lock'));
  }
  try {
    if (writable) {
      try {
        lock = await open(join(directory, '.writer.lock'), 'wx', 0o600);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST')
          fail('Memory writer lock already owned');
        throw error;
      }
      lockIdentity = await lock.stat();
      await lock.writeFile(JSON.stringify({ token }));
      await lock.sync();
    }
    try {
      index = validateIndex(await readJSON(join(directory, 'memory-index.json')));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || !writable) throw error;
      const existing = await readdir(directory);
      if (existing.some((name) => name !== '.writer.lock'))
        fail('Missing Memory index in nonempty library');
      index = { schemaVersion: 'explicit-memory@1', libraryId: randomUUID(), entries: [] };
      await ensureSafeDirectory(join(directory, 'entries'));
      await ensureSafeDirectory(join(directory, 'intents'));
      await replaceIndex(directory, index);
    }
    await safeDirectory(join(directory, 'entries'));
    await safeDirectory(join(directory, 'intents'));
  } catch (error) {
    await release();
    throw error;
  }
  const libraryId = index.libraryId;
  const ready = () => {
    if (closed || closing) fail('Memory library closed');
  };
  async function current() {
    await safeDirectory(directory);
    const latest = validateIndex(await readJSON(join(directory, 'memory-index.json')));
    if (latest.libraryId !== libraryId) fail('Memory library identity changed');
    return latest;
  }
  async function metadata(id: unknown) {
    if (!idString(id)) fail('Invalid Memory entry id');
    return (await current()).entries.find((item) => item.id === id);
  }
  async function readActive(id: string, item: IndexEntry): Promise<MemoryEntry> {
    const path = await safeDirectory(join(directory, 'entries', id));
    const record = await readJSON(join(path, item.revision + '.json'), 16384);
    if (
      !object(record) ||
      typeof record.text !== 'string' ||
      typeof record.sha256 !== 'string' ||
      sha256(JSON.stringify(record)) !== item.recordHash ||
      record.kind !== 'memory-entry' ||
      record.libraryId !== libraryId ||
      record.id !== id ||
      record.revision !== item.revision ||
      record.sha256 !== item.sha256 ||
      sha256(record.text) !== item.sha256 ||
      (record.pinned !== undefined && record.pinned !== true) ||
      record.pinned !== item.pinned
    )
      fail('Corrupt Memory record identity');
    return record as Fields & MemoryEntry;
  }
  async function read(id: string) {
    ready();
    const item = await metadata(id);
    if (!item?.active) fail('Memory entry forgotten or unavailable');
    return readActive(id, item);
  }
  async function withheldRecord(id: string, item: IndexEntry) {
    const path = await safeDirectory(join(directory, 'entries', id)),
      record = await readJSON(join(path, item.revision + '.json'), 16384);
    const paused = item.pausedFrom !== undefined;
    if (
      !object(record) ||
      item.active !== false ||
      item.sha256 !== null ||
      record.kind !== (paused ? 'memory-paused' : 'memory-tombstone') ||
      record.libraryId !== libraryId ||
      record.id !== id ||
      record.revision !== item.revision ||
      record.pausedFrom !== item.pausedFrom ||
      Object.hasOwn(record, 'text') ||
      sha256(JSON.stringify(record)) !== item.recordHash
    )
      fail(paused ? 'Corrupt paused Memory identity' : 'Corrupt Memory tombstone identity');
    return record;
  }
  async function unavailable(id: string, item: IndexEntry | undefined) {
    if (item) await withheldRecord(id, item);
    return {
      kind: 'memory-unavailable' as const,
      libraryId,
      id,
      revision: item?.revision ?? 0,
      reason: item ? (item.pausedFrom !== undefined ? 'paused' : 'forgotten') : 'not-found',
      recordHash: item?.recordHash ?? null
    };
  }
  async function readSelected(selection: MemoryRevision) {
    ready();
    const { id, revision, sha256 } = selection;
    const eligible = (item: IndexEntry | undefined): item is IndexEntry =>
      item?.active === true && item.revision === revision && item.sha256 === sha256;
    const item = await metadata(id);
    if (!eligible(item)) return null;
    const result = await readActive(id, item);
    return eligible(await metadata(id)) ? result : null;
  }
  async function describeStatus(id: string, item: IndexEntry | undefined) {
    if (!item) return { kind: 'memory-status', libraryId, id, status: 'missing', revision: 0 };
    const record = item.active ? await readActive(id, item) : await withheldRecord(id, item);
    return {
      kind: 'memory-status',
      libraryId,
      id,
      status: item.active ? 'active' : item.pausedFrom !== undefined ? 'paused' : 'forgotten',
      revision: item.revision,
      sha256: item.sha256,
      recordHash: item.recordHash,
      pinned: item.pinned === true,
      provenance: record.provenance
    };
  }
  async function inspect(id: string) {
    ready();
    return describeStatus(id, await metadata(id));
  }
  async function inspectAll() {
    ready();
    const items = (await current()).entries;
    const entries: Awaited<ReturnType<typeof describeStatus>>[] = [];
    for (const item of items) entries.push(await describeStatus(item.id, item));
    return { kind: 'memory-status-list', libraryId, entries };
  }
  async function readOptional(id: string) {
    ready();
    const item = await metadata(id);
    return item?.active ? readActive(id, item) : unavailable(id, item);
  }
  async function verifyReadObservation(value: unknown, id: string) {
    ready();
    if (!idString(id) || !object(value) || value.libraryId !== libraryId || value.id !== id)
      fail('Invalid Memory read observation');
    const item = await metadata(id);
    if (value.kind === 'memory-entry') {
      const provenance = value.provenance;
      // Verify original immutable bytes, including an old acknowledged entry.
      // Forgetting still removes its text from the future working projection.
      if (
        Object.keys(value).sort().join(',') !==
          (value.pinned === true
            ? 'id,kind,libraryId,pinned,provenance,revision,sha256,text'
            : 'id,kind,libraryId,provenance,revision,sha256,text') ||
        !item ||
        !positive(value.revision) ||
        value.revision > item.revision ||
        typeof value.text !== 'string' ||
        !value.text.trim() ||
        Buffer.byteLength(value.text) > 8000 ||
        sha256(value.text) !== value.sha256 ||
        !object(provenance) ||
        typeof provenance.operation !== 'string' ||
        Object.keys(provenance).sort().join(',') !== 'intentId,operation,origin' ||
        !['save', 'revise', 'restore', 'pin', 'unpin'].includes(provenance.operation) ||
        !['intentId', 'origin'].every(
          (k) => typeof provenance[k] === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(provenance[k])
        )
      )
        fail('Invalid Memory entry observation');
      const path = await safeDirectory(join(directory, 'entries', id)),
        record = await readJSON(join(path, value.revision + '.json'), 16384);
      if (
        JSON.stringify(record) !== JSON.stringify(value) ||
        (value.revision === item.revision &&
          (!item.active ||
            sha256(JSON.stringify(record)) !== item.recordHash ||
            value.sha256 !== item.sha256))
      )
        fail('Memory entry observation mismatch');
      if (!item.active) await unavailable(id, item);
      return true;
    }
    if (
      Object.keys(value).sort().join(',') !== 'id,kind,libraryId,reason,recordHash,revision' ||
      value.kind !== 'memory-unavailable'
    )
      fail('Invalid Memory unavailable observation');
    if (item?.active) fail('Memory unavailable observation changed');
    const expected = await unavailable(id, item);
    if (Object.keys(expected).some((key) => value[key] !== expected[key as keyof typeof expected]))
      fail('Memory unavailable observation mismatch');
    return true;
  }
  function mutate(
    operation: MutationName,
    id: string | null | undefined,
    expectedRevision: number | null | undefined,
    value: unknown,
    options: Partial<MutationOptions> = {}
  ): Promise<MemoryReceipt> {
    ready();
    if (!writable) fail('Memory library is read only');
    const signal = options.signal;
    signal?.throwIfAborted();
    const intent = structuredClone(options.intent);
    let text = ['forget', 'pause', 'restore', 'pin', 'unpin'].includes(operation)
      ? undefined
      : candidateText(value);
    const work = queue.then(async (): Promise<MemoryReceipt> => {
      signal?.throwIfAborted();
      const latest = await current();
      const old = id ? latest.entries.find((item) => item.id === id) : null;
      if (operation !== 'save') {
        const paused = old?.pausedFrom !== undefined;
        if (
          !old ||
          (operation === 'restore' ? !paused : !old.active && !(operation === 'forget' && paused))
        )
          fail('Memory entry forgotten or unavailable');
        if (old.revision !== expectedRevision) fail('Memory revision conflict');
        if (operation === 'pause' && old.pinned === true)
          fail('Pinned Memory must be unpinned before pause');
        if (operation === 'pin' || operation === 'unpin') {
          if ((old.pinned === true) === (operation === 'pin')) fail('No Memory pin change');
          text = (await readActive(old.id, old)).text;
        }
        if (paused) {
          await withheldRecord(old.id, old);
          if (operation === 'restore') {
            const prior = await readJSON(
              join(
                await safeDirectory(join(directory, 'entries', old.id)),
                old.revision - 1 + '.json'
              ),
              16384
            );
            if (
              !object(prior) ||
              prior.kind !== 'memory-entry' ||
              prior.libraryId !== libraryId ||
              prior.id !== id ||
              prior.revision !== old.revision - 1 ||
              sha256(JSON.stringify(prior)) !== old.pausedFrom ||
              typeof prior.text !== 'string' ||
              sha256(prior.text) !== prior.sha256
            )
              fail('Corrupt paused Memory source');
            text = prior.text;
          }
        }
      }
      if (
        !object(intent) ||
        intent.explicit !== true ||
        intent.libraryId !== libraryId ||
        intent.operation !== operation ||
        typeof intent.intentId !== 'string' ||
        !/^[A-Za-z0-9_-]{1,100}$/.test(intent.intentId) ||
        typeof intent.origin !== 'string' ||
        !/^[A-Za-z0-9_-]{1,100}$/.test(intent.origin) ||
        (['save', 'revise'].includes(operation) &&
          (text === undefined || intent.approvedTextHash !== sha256(text))) ||
        (operation !== 'save' &&
          (intent.entryId !== id || intent.expectedRevision !== expectedRevision))
      )
        fail('Missing or mismatched authorized Memory intent/library/operation/content');
      if (operation === 'save' && latest.entries.length >= 64) fail('Memory entry limit');
      const reserved = join(directory, 'intents');
      await safeDirectory(reserved);
      const reservation = sha256(intent.intentId) + '.json';
      try {
        await publishImmutable(
          reserved,
          reservation,
          JSON.stringify({ libraryId, intent }) + '\n',
          signal
        );
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST')
          fail('Memory intent already consumed');
        throw error;
      }
      const entryId = id || randomUUID();
      const revision = (old?.revision || 0) + 1;
      const partialPaths = ['intents/' + reservation];
      try {
        const pinned = operation === 'pin' || (operation === 'revise' && old?.pinned === true);
        const record = {
          kind:
            operation === 'forget'
              ? 'memory-tombstone'
              : operation === 'pause'
                ? 'memory-paused'
                : 'memory-entry',
          libraryId,
          id: entryId,
          revision,
          ...(text === undefined ? {} : { text, sha256: sha256(text) }),
          ...(operation === 'pause' ? { pausedFrom: old!.recordHash } : {}),
          ...(pinned ? { pinned: true as const } : {}),
          provenance: { intentId: intent.intentId, origin: intent.origin, operation }
        };
        const recordHash = sha256(JSON.stringify(record));
        const folder = await ensureSafeDirectory(join(directory, 'entries', entryId));
        await publishImmutable(folder, revision + '.json', JSON.stringify(record) + '\n', signal);
        partialPaths.push('entries/' + entryId + '/' + revision + '.json');
        const item = {
          id: entryId,
          revision,
          active: !['forget', 'pause'].includes(operation),
          sha256: text === undefined ? null : sha256(text),
          recordHash,
          ...(operation === 'pause' ? { pausedFrom: old!.recordHash } : {}),
          ...(pinned ? { pinned: true as const } : {})
        };
        const entries = latest.entries.filter((entry) => entry.id !== entryId);
        entries.push(item);
        signal?.throwIfAborted();
        await replaceIndex(directory, { ...latest, entries });
        return {
          kind: 'memory-write-receipt',
          libraryId,
          id: entryId,
          revision,
          sha256: item.sha256,
          operation: (
            {
              save: 'saved',
              revise: 'revised',
              forget: 'forgotten',
              pause: 'paused',
              restore: 'restored',
              pin: 'pinned',
              unpin: 'unpinned'
            } as const
          )[operation],
          intentId: intent.intentId,
          recordHash
        };
      } catch (caught) {
        const error = caught as PartialError;
        error.partialPaths = partialPaths;
        error.intentConsumed = true;
        error.memoryEffect = {
          kind: 'memory-partial-effect',
          libraryId,
          intentId: intent.intentId,
          entryId,
          revision,
          intentConsumed: true,
          revisionPublished: partialPaths.length > 1
        };
        throw error;
      }
    });
    queue = work.catch(() => {});
    return work;
  }
  return Object.freeze({
    libraryId,
    async list() {
      ready();
      return (await current()).entries
        .filter((item) => item.active)
        .map(({ recordHash, ...item }) => ({ libraryId, ...item }));
    },
    async search(query: string) {
      ready();
      if (typeof query !== 'string' || !query.trim() || query.length > 256)
        fail('Invalid Memory search');
      const active = (await current()).entries.filter((item) => item.active);
      const results: MemoryEntry[] = [];
      for (const item of active) {
        const value = await read(item.id);
        if (value.text.toLowerCase().includes(query.toLowerCase())) results.push(value);
      }
      return results;
    },
    read,
    readOptional,
    readSelected,
    inspect,
    inspectAll,
    verifyReadObservation,
    async snapshotState(ids?: readonly string[]) {
      ready();
      const latest = await current();
      const selected = ids === undefined ? null : new Set(ids);
      return latest.entries
        .filter((entry) => !selected || selected.has(entry.id))
        .map((entry) => ({ libraryId, ...entry }));
    },
    async state(id: string | undefined) {
      ready();
      const item = await metadata(id);
      return item
        ? { libraryId, ...item }
        : { libraryId, id, active: false, revision: 0, sha256: null };
    },
    save: async (value: { text: string | undefined }, options: MutationOptions) =>
      mutate('save', null, null, value, options),
    revise: async (
      id: string | undefined,
      revision: number | undefined,
      value: { text: string | undefined },
      options: MutationOptions
    ) => mutate('revise', id, revision, value, options),
    forget: async (
      id: string | undefined,
      revision: number | undefined,
      options: MutationOptions
    ) => mutate('forget', id, revision, null, options),
    pause: async (id: string | undefined, revision: number | undefined, options: MutationOptions) =>
      mutate('pause', id, revision, null, options),
    restore: async (
      id: string | undefined,
      revision: number | undefined,
      options: MutationOptions
    ) => mutate('restore', id, revision, null, options),
    pin: async (id: string | undefined, revision: number | undefined, options: MutationOptions) =>
      mutate('pin', id, revision, null, options),
    unpin: async (id: string | undefined, revision: number | undefined, options: MutationOptions) =>
      mutate('unpin', id, revision, null, options),
    async close() {
      if (closed) return;
      closing = true;
      await queue;
      await release();
      closed = true;
    }
  });
}

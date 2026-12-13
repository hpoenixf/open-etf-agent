import { openMemoryLibrary } from '../memory.mjs';
import { createMemoryBindings } from '../memory-tools.mjs';

import type { MemoryRevision } from './library.mts';
import type { MemoryIdentity } from './projection.mts';
type Fields = Record<string, unknown>;
type Selection = {
  schemaVersion: 'selected-memory@1';
  libraryId: string;
  entries: MemoryRevision[];
};
const object = (value: unknown): value is Fields =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const key = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const digest = /^[a-f0-9]{64}$/;
function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
const version = 'selected-memory@1';
export function normalizeMemoryIds(ids: unknown): string[] {
  if (
    !Array.isArray(ids) ||
    ids.length < 1 ||
    ids.length > 16 ||
    ids.some((id) => typeof id !== 'string' || !key.test(id)) ||
    new Set(ids).size !== ids.length
  )
    fail('PROJECT_MEMORY_SELECTION');
  return [...ids].sort();
}
export function validateMemorySelection(selection: unknown): Selection {
  if (
    !object(selection) ||
    typeof selection.libraryId !== 'string' ||
    !Array.isArray(selection.entries) ||
    selection.schemaVersion !== version ||
    !key.test(selection.libraryId) ||
    Object.keys(selection).sort().join(',') !== 'entries,libraryId,schemaVersion'
  )
    fail('PROJECT_MEMORY_SELECTION');
  const ids = normalizeMemoryIds(
    selection.entries.map((entry: unknown) => (object(entry) ? entry.id : undefined))
  );
  for (let i = 0; i < ids.length; i++) {
    const entry: unknown = selection.entries[i];
    if (
      !object(entry) ||
      entry.id !== ids[i] ||
      typeof entry.sha256 !== 'string' ||
      typeof entry.revision !== 'number' ||
      Object.keys(entry).sort().join(',') !== 'id,revision,sha256' ||
      !Number.isSafeInteger(entry.revision) ||
      entry.revision < 1 ||
      !digest.test(entry.sha256)
    )
      fail('PROJECT_MEMORY_SELECTION');
  }
  return selection as Fields & Selection;
}
export async function freezeMemorySelection({
  directory,
  ids: source
}: {
  directory: string;
  ids: readonly string[];
}): Promise<Selection> {
  const ids = normalizeMemoryIds(source);
  const library = await openMemoryLibrary({ directory });
  try {
    const active = new Map((await library.list()).map((item) => [item.id, item]));
    const entries = ids.map((id) => {
      const item = active.get(id);
      if (!item || item.sha256 === null) fail('PROJECT_MEMORY_SELECTION_UNAVAILABLE');
      return { id, revision: item.revision, sha256: item.sha256 };
    });
    return { schemaVersion: version, libraryId: library.libraryId, entries };
  } finally {
    await library.close();
  }
}
export async function openSelectedMemory({
  directory,
  selection: input
}: {
  directory: string;
  selection: unknown;
}) {
  const selection = validateMemorySelection(input);
  const library = await openMemoryLibrary({ directory });
  try {
    if (library.libraryId !== selection.libraryId) fail('PROJECT_MEMORY_CHANGED');
    const selected = new Map(selection.entries.map((entry) => [entry.id, entry]));
    const unavailable = (id: string) => ({
      kind: 'memory-unavailable' as const,
      libraryId: library.libraryId,
      id,
      revision: 0,
      reason: 'not-selected-or-current',
      recordHash: null
    });
    const readOptional = async (id: string) => {
      const entry = selected.get(id);
      return entry ? ((await library.readSelected(entry)) ?? unavailable(id)) : unavailable(id);
    };
    const activeEntries = async () => {
      const rows = [];
      for (const entry of selected.values()) {
        const current = await library.readSelected(entry);
        if (current) rows.push(current);
      }
      return rows;
    };
    const facade = Object.freeze({
      libraryId: library.libraryId,
      async list() {
        return (await activeEntries()).map(({ id, libraryId, revision, sha256 }) => ({
          id,
          libraryId,
          revision,
          sha256,
          active: true
        }));
      },
      async search(query: string) {
        return (await activeEntries()).filter((entry) =>
          entry.text.toLowerCase().includes(query.toLowerCase())
        );
      },
      readOptional,
      async state(id: string) {
        const entry = selected.get(id);
        if (!entry) return { libraryId: library.libraryId, id, active: false };
        const current = await library.state(id);
        return {
          ...current,
          active:
            current.active && current.revision === entry.revision && current.sha256 === entry.sha256
        };
      },
      async verifyReadObservation(value: unknown, id: string) {
        if (!object(value)) fail('PROJECT_MEMORY_READBACK');
        if (value?.kind === 'memory-unavailable') {
          const expected = unavailable(id);
          if (
            Object.keys(value).length !== Object.keys(expected).length ||
            Object.keys(expected).some((k) => value[k] !== expected[k as keyof typeof expected])
          )
            fail('PROJECT_MEMORY_READBACK');
          return true;
        }
        const entry = selected.get(id);
        if (!entry || value?.revision !== entry.revision || value?.sha256 !== entry.sha256)
          fail('PROJECT_MEMORY_READBACK');
        return library.verifyReadObservation(value, id);
      }
    });
    async function snapshotCurrentness() {
      const current = new Map(
        (await library.snapshotState([...selected.keys()])).map((value) => [value.id, value])
      );
      return (ref: MemoryIdentity) => {
        const pinned = selected.get(ref.id),
          item = current.get(ref.id);
        return ref.libraryId === library.libraryId && item && pinned
          ? {
              ...item,
              active:
                item.active && item.revision === pinned.revision && item.sha256 === pinned.sha256
            }
          : null;
      };
    }
    return {
      library: facade,
      snapshotCurrentness,
      extensions: createMemoryBindings({ library: facade }).filter((tool) => !tool.memoryEffect),
      close: () => library.close()
    };
  } catch (error) {
    await library.close();
    throw error;
  }
}

export function memoryEntryIdentities(
  messages: readonly { role: string; result?: { status?: unknown; value?: unknown } | null }[]
) {
  const identities = new Map<string, MemoryRevision & { libraryId: string }>();
  function visit(value: unknown): void {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (!object(value)) return;
    if (
      value.kind === 'memory-entry' &&
      typeof value.libraryId === 'string' &&
      key.test(value.libraryId) &&
      typeof value.id === 'string' &&
      key.test(value.id) &&
      typeof value.revision === 'number' &&
      Number.isSafeInteger(value.revision) &&
      value.revision > 0 &&
      typeof value.sha256 === 'string' &&
      digest.test(value.sha256)
    ) {
      const { libraryId, id, revision, sha256 } = value;
      identities.set(JSON.stringify([libraryId, id, revision, sha256]), {
        libraryId,
        id,
        revision,
        sha256
      });
      return;
    }
    for (const item of Object.values(value)) visit(item);
  }
  for (const message of messages)
    if (message.role === 'tool' && message.result?.status === 'succeeded')
      visit(message.result.value);
  return [...identities.values()];
}

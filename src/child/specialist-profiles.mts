import type { ChildMethod } from './runner.mts';

type Kind = 'profile' | 'preset';
type ProfileInput = {
  name: string;
  description: string;
  enabled: boolean;
  method: ChildMethod;
};
type ProfileRef = { profileId: string; revision: number };
type PresetInput = { name: string; profiles: ProfileRef[] };
type Revision = {
  revision: number;
  tombstone: boolean;
  creationInputSha256: string;
};
type ProfileRecord = ProfileInput & Revision & { profileId: string; contentSha256: string };
type PresetRecord = PresetInput & Revision & { presetId: string; contentSha256: string };
type RecordInput = { profile: ProfileInput; preset: PresetInput };
type Records = { profile: ProfileRecord; preset: PresetRecord };
type CatalogState = {
  schemaVersion: 'specialist-store@1';
  projectId: string;
  ordinal: number;
  previousSha256: string | null;
  profiles: ProfileRecord[];
  presets: PresetRecord[];
};
type Seal = { state: CatalogState; stateSha256: string };
type Repair = { name: string; record: Seal };
type StoreOptions = { directory: string; projectId: unknown; create?: boolean };
type Mutation<K extends Kind> = {
  items(state: CatalogState): readonly Records[K][];
  id(record: Records[K]): string;
  input(raw: unknown): RecordInput[K];
  removal(record: Records[K]): RecordInput[K];
  seal(record: RecordInput[K], id: string, revision: Revision): Records[K];
  replace(state: CatalogState, items: Records[K][]): CatalogState;
  check?(state: CatalogState, record: Records[K]): void;
};
const fileCode = (error: unknown) =>
  typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;

import { open, constants, readdir, mkdir, lstat } from 'node:fs/promises';
import { join, dirname, basename, resolve } from 'node:path';
import { safeDirectory, ensureSafeDirectory, publishImmutable } from '../storage-files.mjs';
import { sha256 } from '../source.mjs';
import { normalizeChildMethod } from '../child.mjs';
import { normalizeChildExecution } from '../child-execution.mjs';
function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
const object = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const canonical = (v: unknown) =>
  JSON.stringify(v, (_, x) =>
    object(x)
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .map((k) => [k, x[k]])
        )
      : x
  );
const hash = (v: unknown) => sha256(canonical(v));
function exact(v: unknown, fields: readonly string[]): asserts v is Record<string, unknown> {
  if (!object(v) || Object.keys(v).sort().join(',') !== [...fields].sort().join(','))
    fail('SPECIALIST_FIELDS');
}
const identifier = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(v);
const hex = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const revision = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const name = (v: unknown): string => {
  if (typeof v !== 'string' || !v.trim() || Buffer.byteLength(v) > 160) fail('SPECIALIST_NAME');
  return v;
};
const LIMIT = 262144;
const generationName = (n: number) => String(n).padStart(8, '0') + '.json';
const generationOrdinal = (name: string) => {
  if (!/^[0-9]{8,16}\.json$/.test(name)) fail('SPECIALIST_CORRUPT');
  const n = Number(name.slice(0, -5));
  if (!revision(n) || generationName(n) !== name) fail('SPECIALIST_CORRUPT');
  return n;
};
function profileInput(v: unknown): ProfileInput {
  exact(v, ['name', 'description', 'enabled', 'method']);
  const label = name(v.name);
  if (
    typeof v.description !== 'string' ||
    Buffer.byteLength(v.description) > 500 ||
    typeof v.enabled !== 'boolean'
  )
    fail('SPECIALIST_PROFILE');
  return {
    ...v,
    name: label,
    description: v.description,
    enabled: v.enabled,
    method: normalizeChildMethod(v.method)
  };
}
function refs(v: unknown): ProfileRef[] {
  if (!Array.isArray(v) || v.length < 1 || v.length > 8) fail('SPECIALIST_SELECTION');
  const seen = new Set();
  return v.map((x: unknown) => {
    exact(x, ['profileId', 'revision']);
    if (!identifier(x.profileId) || !revision(x.revision) || seen.has(x.profileId))
      fail('SPECIALIST_SELECTION');
    seen.add(x.profileId);
    return { ...x, profileId: x.profileId, revision: x.revision };
  });
}
function presetInput(v: unknown): PresetInput {
  exact(v, ['name', 'profiles']);
  return { name: name(v.name), profiles: refs(v.profiles) };
}
function checkedRecord<K extends Kind>(r: unknown, kind: K): asserts r is Records[K] {
  const fields =
    kind === 'profile'
      ? [
          'profileId',
          'revision',
          'name',
          'description',
          'enabled',
          'method',
          'tombstone',
          'contentSha256'
        ]
      : ['presetId', 'revision', 'name', 'profiles', 'tombstone', 'contentSha256'];
  exact(r, [...fields, 'creationInputSha256']);
  if (!hex(r.creationInputSha256)) fail('SPECIALIST_CORRUPT');
  const { contentSha256, ...content } = r;
  if (
    contentSha256 !== hash(content) ||
    !identifier(r[kind + 'Id']) ||
    !revision(r.revision) ||
    typeof r.tombstone !== 'boolean'
  )
    fail('SPECIALIST_CORRUPT');
  if (kind === 'profile') {
    profileInput({
      name: r.name,
      description: r.description,
      enabled: r.enabled,
      method: r.method
    });
    if (r.tombstone && r.enabled) fail('SPECIALIST_CORRUPT');
  } else presetInput({ name: r.name, profiles: r.profiles });
}
const sealed = <T extends object>(r: T) => ({ ...r, contentSha256: hash(r) });
async function readJson(path: string): Promise<unknown> {
  const f = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await f.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > LIMIT) fail('SPECIALIST_UNSAFE_FILE');
    const b = Buffer.alloc(LIMIT + 1);
    let size = 0;
    for (;;) {
      const r = await f.read(b, size, b.length - size);
      size += r.bytesRead;
      if (!r.bytesRead || size === b.length) break;
    }
    if (size > LIMIT) fail('SPECIALIST_LIMIT');
    try {
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(b.subarray(0, size)));
    } catch {
      fail('SPECIALIST_CORRUPT');
    }
  } finally {
    await f.close();
  }
}
function validateState(
  s: unknown,
  projectId: string,
  ordinal: number,
  previousSha256: string | null
): asserts s is CatalogState {
  exact(s, ['schemaVersion', 'projectId', 'ordinal', 'previousSha256', 'profiles', 'presets']);
  if (s.schemaVersion !== 'specialist-store@1' || s.projectId !== projectId)
    fail('SPECIALIST_SCOPE');
  if (
    s.ordinal !== ordinal ||
    s.previousSha256 !== previousSha256 ||
    !Array.isArray(s.profiles) ||
    !Array.isArray(s.presets) ||
    s.profiles.length > 32 ||
    s.presets.length > 32
  )
    fail('SPECIALIST_CORRUPT');
  function check<K extends Kind>(
    records: unknown[],
    kind: K,
    identify: (item: Records[K]) => string
  ): asserts records is Records[K][] {
    const ids = new Set();
    for (const r of records) {
      checkedRecord(r, kind);
      const id = identify(r);
      if (ids.has(id)) fail('SPECIALIST_CORRUPT');
      ids.add(id);
    }
  }
  const profiles: unknown[] = s.profiles;
  const presets: unknown[] = s.presets;
  check(profiles, 'profile', (p) => p.profileId);
  check(presets, 'preset', (p) => p.presetId);
  if (
    profiles.filter((p) => !p.tombstone).length > 16 ||
    presets.filter((p) => !p.tombstone).length > 16 ||
    profiles.filter((p) => p.enabled && !p.tombstone).length > 8
  )
    fail('SPECIALIST_CAPACITY');
}
/** Explicit project-local configuration, never authority, task queue or model execution. */
export const openSpecialistProfiles = (options: StoreOptions) => openStore(options, false);
export const recoverSpecialistProfiles = (options: StoreOptions) =>
  openStore({ ...options, create: false }, true);
async function openStore(
  { directory, projectId: requested, create = false }: StoreOptions,
  recover: boolean
) {
  if (!identifier(requested) || typeof create !== 'boolean') fail('SPECIALIST_SCOPE');
  const projectId = requested;
  directory = resolve(directory);
  const parent = await safeDirectory(dirname(directory)),
    registration = join(parent, '.' + basename(directory) + '-registration');
  let registered = true;
  try {
    await lstat(registration);
  } catch (e) {
    if (fileCode(e) !== 'ENOENT') throw e;
    registered = false;
  }
  async function durable(dir: string, name: string, value: unknown) {
    await publishImmutable(dir, name, Buffer.from(canonical(value) + '\n'));
    const d = await open(dir, 'r');
    try {
      await d.sync();
    } finally {
      await d.close();
    }
  }
  if (!registered) {
    if (!create) fail('ENOENT');
    try {
      await lstat(directory);
      fail('SPECIALIST_REGISTRATION_MISSING');
    } catch (e) {
      if (fileCode(e) !== 'ENOENT') throw e;
    }
    try {
      await mkdir(registration);
    } catch (e) {
      if (fileCode(e) === 'EEXIST') fail('SPECIALIST_CONFLICT');
      throw e;
    }
    await durable(registration, 'identity.json', {
      schemaVersion: 'specialist-registration@1',
      projectId,
      directoryName: basename(directory)
    });
    const d = await open(parent, 'r');
    try {
      await d.sync();
    } finally {
      await d.close();
    }
    await mkdir(directory);
    await publish({
      schemaVersion: 'specialist-store@1',
      projectId,
      ordinal: 1,
      previousSha256: null,
      profiles: [],
      presets: []
    });
  }
  await safeDirectory(registration);
  const identity = await readJson(join(registration, 'identity.json'));
  if (
    canonical(identity) !==
    canonical({
      schemaVersion: 'specialist-registration@1',
      projectId,
      directoryName: basename(directory)
    })
  )
    fail('SPECIALIST_SCOPE');
  directory = await safeDirectory(directory);
  // Prepared bodies are content-addressed and retained: a missing acknowledged
  // snapshot can only be reconstructed from bytes already bound by its seal.
  async function immutableExact(dir: string, name: string, value: unknown) {
    try {
      await durable(dir, name, value);
      return true;
    } catch (e) {
      if (fileCode(e) !== 'EEXIST') throw e;
      const existing = await readJson(join(dir, name));
      if (canonical(existing) !== canonical(value)) fail('SPECIALIST_HEAD_CHANGED');
      return false;
    }
  }
  async function read(allowRecovery = false) {
    await safeDirectory(registration);
    await safeDirectory(directory);
    const seals = (await readdir(registration))
      .filter((n) => n !== 'identity.json' && !n.startsWith('.'))
      .map((name) => ({ name, ordinal: generationOrdinal(name) }))
      .sort((a, b) => a.ordinal - b.ordinal);
    if (!seals.length) fail('SPECIALIST_UNINITIALIZED');
    let last: CatalogState | null = null,
      previous: string | null = null;
    const repairs: Repair[] = [];
    for (const [i, { name, ordinal }] of seals.entries()) {
      if (ordinal !== i + 1) fail('SPECIALIST_CORRUPT');
      const seal = await readJson(join(registration, name));
      exact(seal, ['ordinal', 'stateSha256']);
      if (seal.ordinal !== ordinal || !hex(seal.stateSha256)) fail('SPECIALIST_HEAD_CHANGED');
      let record: unknown,
        missing = false;
      try {
        record = await readJson(join(directory, name));
      } catch (e) {
        if (fileCode(e) !== 'ENOENT') throw e;
        missing = true;
        try {
          record = await readJson(join(registration, '.prepared-' + seal.stateSha256 + '.json'));
        } catch (e) {
          if (fileCode(e) === 'ENOENT') fail('SPECIALIST_HEAD_MISSING');
          throw e;
        }
      }
      exact(record, ['state', 'stateSha256']);
      if (seal.stateSha256 !== record.stateSha256) fail('SPECIALIST_HEAD_CHANGED');
      if (hash(record.state) !== seal.stateSha256) fail('SPECIALIST_CORRUPT');
      const state = record.state;
      validateState(state, projectId, ordinal, previous);
      if (missing) repairs.push({ name, record: { state, stateSha256: seal.stateSha256 } });
      last = state;
      previous = seal.stateSha256;
    }
    // Reject non-canonical or unsealed visible snapshots; hidden publication temps
    // are never interpreted as committed generations.
    for (const e of await readdir(directory, { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue;
      if (!e.isFile()) fail('SPECIALIST_CORRUPT');
      const ordinal = generationOrdinal(e.name);
      if (ordinal > seals.length) fail('SPECIALIST_HEAD_MISSING');
    }
    const finalSeals = (await readdir(registration))
      .filter((n) => n !== 'identity.json' && !n.startsWith('.'))
      .sort();
    if (canonical(finalSeals) !== canonical(seals.map((s) => s.name).sort()))
      fail('SPECIALIST_CONFLICT');
    // No repair is attempted until every sealed generation and visible directory
    // entry has passed validation. Ordinary reads never publish, even create:true.
    if (repairs.length && !allowRecovery) fail('SPECIALIST_RECOVERY_NEEDED');
    let repairedCount = 0;
    for (const { name, record } of repairs)
      if (await immutableExact(directory, name, record)) repairedCount++;
    if (!last || !previous) fail('SPECIALIST_UNINITIALIZED');
    return {
      state: last,
      sha256: previous,
      recovery: { repairedCount, alreadyPresentCount: repairs.length - repairedCount }
    };
  }
  async function publish(state: CatalogState) {
    const record = { state, stateSha256: hash(state) },
      bytes = Buffer.from(canonical(record) + '\n');
    if (bytes.length > LIMIT) fail('SPECIALIST_LIMIT');
    const name = generationName(state.ordinal);
    await immutableExact(registration, '.prepared-' + record.stateSha256 + '.json', record);
    try {
      await durable(registration, name, {
        ordinal: state.ordinal,
        stateSha256: record.stateSha256
      });
    } catch (e) {
      if (fileCode(e) === 'EEXIST') fail('SPECIALIST_CONFLICT');
      throw e;
    }
    await immutableExact(directory, name, record);
  }
  const startup = await read(recover);
  const mutations: { [K in Kind]: Mutation<K> } = {
    profile: {
      items: (state) => state.profiles,
      id: (record) => record.profileId,
      input: profileInput,
      removal: (prior) => ({
        name: prior.name,
        description: prior.description,
        method: prior.method,
        enabled: false
      }),
      seal: (record, id, revision) => sealed({ ...record, profileId: id, ...revision }),
      replace: (state, items) => ({ ...state, profiles: items })
    },
    preset: {
      items: (state) => state.presets,
      id: (record) => record.presetId,
      input: presetInput,
      removal: (prior) => ({ name: prior.name, profiles: prior.profiles }),
      seal: (record, id, revision) => sealed({ ...record, presetId: id, ...revision }),
      replace: (state, items) => ({ ...state, presets: items }),
      check: (state, next) => {
        resolveProfiles(state, next.profiles);
      }
    }
  };
  async function mutate<K extends Kind>(
    kind: K,
    recordId: unknown,
    expected: unknown,
    input: unknown,
    remove = false,
    createId?: unknown
  ): Promise<Records[K]> {
    const { state, sha256: previousSha256 } = await read();
    const operation: Mutation<K> = mutations[kind];
    const items = operation.items(state);
    let next: Records[K];
    if (recordId === null) {
      const parsed = operation.input(input);
      if (!identifier(createId)) fail('SPECIALIST_CREATE_ID_REQUIRED');
      const existing = items.find((p) => operation.id(p) === createId);
      if (existing) {
        if (existing.creationInputSha256 !== hash(parsed)) fail('SPECIALIST_CONFLICT');
        return structuredClone(existing);
      }
      next = operation.seal(parsed, createId, {
        revision: 1,
        tombstone: false,
        creationInputSha256: hash(parsed)
      });
    } else {
      if (!identifier(recordId) || !revision(expected)) fail('SPECIALIST_SELECTION');
      const prior = items.find((p) => operation.id(p) === recordId);
      if (!prior) fail('SPECIALIST_NOT_FOUND');
      if (prior.tombstone) fail('SPECIALIST_REMOVED');
      if (prior.revision !== expected) fail('SPECIALIST_CONFLICT');
      const parsed = remove ? operation.removal(prior) : operation.input(input);
      next = operation.seal(parsed, recordId, {
        revision: prior.revision + 1,
        tombstone: remove,
        creationInputSha256: prior.creationInputSha256
      });
    }
    if (!Number.isSafeInteger(state.ordinal + 1) || !revision(next.revision))
      fail('SPECIALIST_COUNTER_EXHAUSTED');
    if (!remove) operation.check?.(state, next);
    const result = operation.replace(
      { ...state, ordinal: state.ordinal + 1, previousSha256 },
      recordId === null
        ? [...items, next]
        : items.map((p) => (operation.id(p) === recordId ? next : p))
    );
    validateState(result, projectId, result.ordinal, previousSha256);
    await publish(result);
    return structuredClone(next);
  }
  function resolveProfiles(state: CatalogState, selected: unknown) {
    return refs(selected).map((ref) => {
      const p = state.profiles.find((p) => p.profileId === ref.profileId);
      if (!p) fail('SPECIALIST_NOT_FOUND');
      if (p.revision !== ref.revision) fail('SPECIALIST_STALE_PROFILE');
      if (p.tombstone || !p.enabled) fail('SPECIALIST_UNAVAILABLE');
      return p;
    });
  }
  return Object.freeze({
    ...(recover ? { recovery: Object.freeze(startup.recovery) } : {}),
    async list() {
      const { state } = await read();
      return {
        projectId,
        profiles: state.profiles
          .filter((p) => !p.tombstone)
          .map(({ profileId, revision, name, description, enabled, contentSha256 }) => ({
            profileId,
            revision,
            name,
            description,
            enabled,
            contentSha256
          })),
        presets: state.presets.filter((p) => !p.tombstone).map((p) => structuredClone(p))
      };
    },
    async readProfile(profileId: unknown) {
      if (!identifier(profileId)) fail('SPECIALIST_SELECTION');
      const p = (await read()).state.profiles.find((p) => p.profileId === profileId);
      if (!p) fail('SPECIALIST_NOT_FOUND');
      return structuredClone(p);
    },
    async readPreset(presetId: unknown) {
      if (!identifier(presetId)) fail('SPECIALIST_SELECTION');
      const p = (await read()).state.presets.find((p) => p.presetId === presetId);
      if (!p) fail('SPECIALIST_NOT_FOUND');
      return structuredClone(p);
    },
    createProfile: (id: unknown, input: unknown) => mutate('profile', null, null, input, false, id),
    updateProfile: (id: unknown, expected: unknown, input: unknown) =>
      mutate('profile', id, expected, input),
    removeProfile: (id: unknown, expected: unknown) => mutate('profile', id, expected, null, true),
    createPreset: (id: unknown, input: unknown) => mutate('preset', null, null, input, false, id),
    updatePreset: (id: unknown, expected: unknown, input: unknown) =>
      mutate('preset', id, expected, input),
    removePreset: (id: unknown, expected: unknown) => mutate('preset', id, expected, null, true),
    async resolveSelection(selection: unknown) {
      const { state } = await read();
      let selected: unknown,
        preset: PresetRecord | null | undefined = null;
      if (Object.hasOwn((selection ?? {}) as object, 'presetId')) {
        exact(selection, ['presetId', 'revision', 'maxChildren']);
        if (!identifier(selection.presetId) || !revision(selection.revision))
          fail('SPECIALIST_SELECTION');
        preset = state.presets.find((p) => p.presetId === selection.presetId);
        if (!preset || preset.tombstone) fail('SPECIALIST_UNAVAILABLE');
        if (preset.revision !== selection.revision) fail('SPECIALIST_STALE_PRESET');
        selected = preset.profiles;
      } else {
        exact(selection, ['profiles', 'maxChildren']);
        selected = selection.profiles;
      }
      const profiles = resolveProfiles(state, selected),
        execution = normalizeChildExecution({
          schemaVersion: 'child-execution@1',
          maxChildren: selection.maxChildren,
          methods: profiles.map((p) => p.method)
        });
      const metadata = {
        schemaVersion: 'specialist-selection@1',
        projectId,
        selection: structuredClone(selection),
        profiles: profiles.map((p) => ({
          profileId: p.profileId,
          revision: p.revision,
          contentSha256: p.contentSha256,
          methodId: p.method.id,
          methodVersion: p.method.version,
          methodSha256: hash(p.method)
        })),
        ...(preset
          ? {
              preset: {
                presetId: preset.presetId,
                revision: preset.revision,
                contentSha256: preset.contentSha256
              }
            }
          : {})
      };
      return { execution, metadata: { ...metadata, contentSha256: hash(metadata) } };
    }
  });
}

// Verify the frozen identity against its single canonical descriptor copy. No
// mutable catalog is consulted during ACK replay, worker startup or cold read.
export function verifySpecialistSelection(
  metadata: unknown,
  execution: unknown,
  projectId: string
) {
  exact(metadata, [
    'schemaVersion',
    'projectId',
    'selection',
    'profiles',
    'contentSha256',
    ...(object(metadata) && metadata.preset !== undefined ? ['preset'] : [])
  ]);
  const { contentSha256, ...body } = metadata;
  if (
    metadata.schemaVersion !== 'specialist-selection@1' ||
    metadata.projectId !== projectId ||
    hash(body) !== contentSha256
  )
    fail('SPECIALIST_FROZEN_CHANGED');
  const normalized = normalizeChildExecution(execution),
    s = metadata.selection;
  if (Object.hasOwn((s ?? {}) as object, 'presetId')) {
    exact(s, ['presetId', 'revision', 'maxChildren']);
    if (!identifier(s.presetId) || !revision(s.revision)) fail('SPECIALIST_SELECTION');
    exact(metadata.preset, ['presetId', 'revision', 'contentSha256']);
    if (
      metadata.preset.presetId !== s.presetId ||
      metadata.preset.revision !== s.revision ||
      !hex(metadata.preset.contentSha256)
    )
      fail('SPECIALIST_FROZEN_CHANGED');
  } else {
    exact(s, ['profiles', 'maxChildren']);
    refs(s.profiles);
    if (metadata.preset !== undefined) fail('SPECIALIST_FROZEN_CHANGED');
  }
  const profiles = Array.isArray(s.profiles) ? (s.profiles as ProfileRef[]) : undefined;
  if (profiles && profiles.length !== normalized.methods.length) fail('SPECIALIST_FROZEN_CHANGED');
  if (
    normalized.maxChildren !== s.maxChildren ||
    !Array.isArray(metadata.profiles) ||
    metadata.profiles.length !== normalized.methods.length
  )
    fail('SPECIALIST_FROZEN_CHANGED');
  const profileIds = new Set<string>();
  metadata.profiles.forEach((p: unknown, i: number) => {
    exact(p, [
      'profileId',
      'revision',
      'contentSha256',
      'methodId',
      'methodVersion',
      'methodSha256'
    ]);
    const m = normalized.methods[i];
    if (
      !identifier(p.profileId) ||
      !revision(p.revision) ||
      !hex(p.contentSha256) ||
      p.methodId !== m.id ||
      p.methodVersion !== m.version ||
      p.methodSha256 !== hash(m) ||
      (profiles && (p.profileId !== profiles[i]?.profileId || p.revision !== profiles[i]?.revision))
    )
      fail('SPECIALIST_FROZEN_CHANGED');
    profileIds.add(p.profileId);
  });
  if (profileIds.size !== metadata.profiles.length) fail('SPECIALIST_FROZEN_CHANGED');
  return metadata;
}

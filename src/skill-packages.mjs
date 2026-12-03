import {randomUUID} from 'node:crypto';
import {closeSync, openSync, lstatSync} from 'node:fs';
import {join, relative, isAbsolute} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {ensureSafeDirectory, safeDirectory} from './storage-files.mjs';
import {packageFail as fail, packageId, packageVersion, comparePackageVersions, prepareSkillPackage, publishSkillPackage, verifyLockedSkillPackage} from './skill-packages-io.mjs';
export {inspectSkillPackage, checkSkillPackage} from './skill-packages-io.mjs';

const schema = 'skill-package-state@1';
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).sort().join(',') === [...keys].sort().join(',');
const limits = {packages: 64, versions: 32};
const errorCode = error => typeof error?.code === 'string' && /^SKILL_PACKAGE_[A-Z_]{1,70}$/.test(error.code) ? error.code : 'SKILL_PACKAGE_UNAVAILABLE';
function validState(value) {
  if (!exact(value, ['schemaVersion', 'storeId', 'generation', 'packages']) || value.schemaVersion !== schema ||
      typeof value.storeId !== 'string' || !/^[a-f0-9-]{36}$/.test(value.storeId) || !Number.isSafeInteger(value.generation) || value.generation < 0 ||
      !Array.isArray(value.packages) || value.packages.length > limits.packages || new Set(value.packages.map(p => p?.id)).size !== value.packages.length) fail('SKILL_PACKAGE_STORE_INVALID');
  for (const p of value.packages) {
    if (!exact(p, ['id', 'enabled', 'selectedVersion', 'previousVersion', 'versions']) || !packageId(p.id) || typeof p.enabled !== 'boolean' ||
        !packageVersion(p.selectedVersion) || p.previousVersion !== null && !packageVersion(p.previousVersion) || !Array.isArray(p.versions) || !p.versions.length ||
        p.versions.length > limits.versions || new Set(p.versions.map(v => v?.version)).size !== p.versions.length ||
        p.versions.some(v => !exact(v, ['version', 'digest']) || !packageVersion(v.version) || !hash(v.digest)) ||
        !p.versions.some(v => v.version === p.selectedVersion) || p.previousVersion !== null && !p.versions.some(v => v.version === p.previousVersion)) fail('SKILL_PACKAGE_STORE_INVALID');
  }
  return value;
}
function safeStoreFile(path) {
  try {const stat = lstatSync(path); if (!stat.isFile() || stat.nlink !== 1) fail('SKILL_PACKAGE_STORE_UNSAFE'); return true;}
  catch (error) {if (error.code === 'ENOENT') return false; throw error;}
}
const lockFor = p => p.versions.find(v => v.version === p.selectedVersion);
const item = p => ({id: p.id, version: p.selectedVersion, digest: lockFor(p).digest, enabled: p.enabled,
  previousVersion: p.previousVersion, installedVersions: structuredClone(p.versions)});

export async function openSkillPackageStore({directory, create = false, readOnly = false} = {}) {
  if (create && readOnly) fail('SKILL_PACKAGE_STORE_OPTIONS_INVALID');
  const root = await (create ? ensureSafeDirectory(directory) : safeDirectory(directory));
  const objects = join(root, 'objects'), staging = join(root, 'staging');
  for (const path of [objects, staging]) await (create ? ensureSafeDirectory(path) : safeDirectory(path));
  const path = join(root, 'skill-packages.sqlite');
  for (const suffix of ['-journal', '-wal', '-shm']) safeStoreFile(path + suffix);
  const existing = safeStoreFile(path); let createdNow = false;
  if (!existing) {
    if (!create) fail('SKILL_PACKAGE_STORE_MISSING');
    try {closeSync(openSync(path, 'wx', 0o600)); createdNow = true;} catch (error) {if (error.code !== 'EEXIST') throw error;}
    if (!safeStoreFile(path)) fail('SKILL_PACKAGE_STORE_UNSAFE');
  }
  const db = new DatabaseSync(path, {readOnly, timeout: 3000});
  try {
    if (!readOnly) db.exec('PRAGMA synchronous=FULL; PRAGMA busy_timeout=3000');
    if (createdNow) {
      db.exec('CREATE TABLE IF NOT EXISTS package_state (id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL) STRICT');
      db.prepare('INSERT OR IGNORE INTO package_state(id,body) VALUES(1,?)').run(JSON.stringify({schemaVersion: schema, storeId: randomUUID(), generation: 0, packages: []}));
    }
    readState();
  } catch (error) {db.close(); throw error;}
  function readState() {
    const row = db.prepare('SELECT body FROM package_state WHERE id=1').get();
    if (!row || Buffer.byteLength(row.body) > 1048576) fail('SKILL_PACKAGE_STORE_INVALID');
    let value; try {value = JSON.parse(row.body);} catch {fail('SKILL_PACKAGE_STORE_INVALID');}
    return validState(value);
  }
  function mutate(operation, expectedGeneration) {
    if (readOnly) fail('SKILL_PACKAGE_STORE_READ_ONLY');
    if (expectedGeneration !== undefined && (!Number.isSafeInteger(expectedGeneration) || expectedGeneration < 0)) fail('SKILL_PACKAGE_GENERATION_INVALID');
    db.exec('BEGIN IMMEDIATE');
    try {
      const state = readState();
      if (expectedGeneration !== undefined && state.generation !== expectedGeneration) fail('SKILL_PACKAGE_GENERATION_CONFLICT');
      const outcome = operation(state);
      if (outcome.changed !== false) {
        state.generation++;
        state.packages.sort((a, b) => a.id.localeCompare(b.id)); validState(state);
        db.prepare('UPDATE package_state SET body=? WHERE id=1').run(JSON.stringify(state));
      }
      db.exec('COMMIT');
      return {schemaVersion: 'skill-package-mutation@1', generation: state.generation, changed: outcome.changed !== false, package: item(outcome.package)};
    } catch (error) {try {db.exec('ROLLBACK');} catch {} throw error;}
  }
  function requirePackage(state, id) {
    if (!packageId(id)) fail('SKILL_PACKAGE_ID_INVALID');
    const found = state.packages.find(p => p.id === id);
    if (!found) fail('SKILL_PACKAGE_NOT_INSTALLED');
    return found;
  }
  function availableFor(id, version, digest) {
    const state = readState(), p = state.packages.find(p => p.id === id);
    if (!p?.enabled || p.selectedVersion !== version || lockFor(p).digest !== digest) fail('SKILL_PACKAGE_NOT_CURRENT');
    return p;
  }
  async function prepare(source) {
    if (readOnly) fail('SKILL_PACKAGE_STORE_READ_ONLY');
    const sourceRoot = await safeDirectory(source);
    const contains = (parent, child) => {const rel = relative(parent, child); return rel === '' || !isAbsolute(rel) && rel !== '..' && !rel.startsWith('../');};
    if (contains(sourceRoot, root) || contains(root, sourceRoot)) fail('SKILL_PACKAGE_SOURCE_STORE_OVERLAP');
    const prepared = await prepareSkillPackage(sourceRoot);
    await publishSkillPackage({objects, staging, prepared});
    return prepared;
  }
  return {
    directory: root,
    lock: () => structuredClone(readState()),
    async list() {
      const state = readState(), packages = [];
      for (const p of state.packages) {
        try {
          const current = await verifyLockedSkillPackage(objects, lockFor(p), p.id);
          packages.push({...item(p), availability: 'ready', metadata: current.metadata, skills: current.skills});
        } catch (error) {packages.push({...item(p), availability: 'unavailable', reason: errorCode(error), skills: []});}
      }
      return {schemaVersion: 'skill-package-list@1', storeId: state.storeId, generation: state.generation, packages};
    },
    async install({source, expectedGeneration} = {}) {
      const prepared = await prepare(source), {id, version} = prepared.metadata;
      return mutate(state => {
        const prior = state.packages.find(p => p.id === id);
        if (prior) {
          const known = prior.versions.find(v => v.version === version);
          if (known && known.digest !== prepared.digest) fail('SKILL_PACKAGE_VERSION_REBIND');
          if (prior.selectedVersion !== version) fail('SKILL_PACKAGE_UPGRADE_REQUIRED');
          return {package: prior, changed: false};
        }
        if (state.packages.length >= limits.packages) fail('SKILL_PACKAGE_INSTALL_LIMIT');
        const entry = {id, enabled: false, selectedVersion: version, previousVersion: null, versions: [{version, digest: prepared.digest}]};
        state.packages.push(entry);
        return {package: entry};
      }, expectedGeneration);
    },
    async enable({id, version, expectedGeneration} = {}) {
      if (!packageVersion(version)) fail('SKILL_PACKAGE_EXACT_VERSION_REQUIRED');
      const state = readState(), p = requirePackage(state, id);
      if (p.selectedVersion !== version) fail('SKILL_PACKAGE_VERSION_CONFLICT');
      const verifiedLock = {...lockFor(p)};
      await verifyLockedSkillPackage(objects, verifiedLock, id);
      return mutate(next => {
        const current = requirePackage(next, id);
        if (current.selectedVersion !== version || lockFor(current).digest !== verifiedLock.digest) fail('SKILL_PACKAGE_VERSION_CONFLICT');
        const changed = !current.enabled; current.enabled = true;
        return {package: current, changed};
      }, expectedGeneration ?? state.generation);
    },
    async upgrade({source, expectedVersion, expectedGeneration} = {}) {
      if (!packageVersion(expectedVersion)) fail('SKILL_PACKAGE_EXACT_VERSION_REQUIRED');
      const prepared = await prepare(source), {id, version} = prepared.metadata;
      return mutate(state => {
        const p = requirePackage(state, id);
        if (p.selectedVersion !== expectedVersion) fail('SKILL_PACKAGE_VERSION_CONFLICT');
        if (comparePackageVersions(version, p.selectedVersion) <= 0) fail('SKILL_PACKAGE_UPGRADE_VERSION_REQUIRED');
        const known = p.versions.find(v => v.version === version);
        if (known && known.digest !== prepared.digest) fail('SKILL_PACKAGE_VERSION_REBIND');
        if (!known) {if (p.versions.length >= limits.versions) fail('SKILL_PACKAGE_VERSION_LIMIT'); p.versions.push({version, digest: prepared.digest});}
        p.previousVersion = p.selectedVersion; p.selectedVersion = version;
        return {package: p};
      }, expectedGeneration);
    },
    async rollback({id, version, expectedGeneration} = {}) {
      const state = readState(), p = requirePackage(state, id), selected = version ?? p.previousVersion;
      if (!packageVersion(selected)) fail('SKILL_PACKAGE_ROLLBACK_VERSION_REQUIRED');
      const target = p.versions.find(v => v.version === selected);
      if (!target) fail('SKILL_PACKAGE_VERSION_NOT_INSTALLED');
      await verifyLockedSkillPackage(objects, target, id);
      return mutate(next => {
        const current = requirePackage(next, id);
        if (current.selectedVersion === selected) return {package: current, changed: false};
        current.previousVersion = current.selectedVersion; current.selectedVersion = selected;
        return {package: current};
      }, expectedGeneration ?? state.generation);
    },
    disable({id, expectedGeneration} = {}) {
      return mutate(state => {const p = requirePackage(state, id), changed = p.enabled; p.enabled = false; return {package: p, changed};}, expectedGeneration);
    },
    async catalog() {
      const state = readState(), entries = new Map(), diagnostics = [];
      for (const p of state.packages.filter(p => p.enabled)) {
        const lock = lockFor(p);
        try {
          const found = await verifyLockedSkillPackage(objects, lock, p.id);
          for (const skill of found.skills) entries.set(p.id + '/' + skill.id, {packageId: p.id, lock: {...lock}, skill});
        } catch (error) {diagnostics.push({packageId: p.id, code: errorCode(error)});}
      }
      const selected = id => {const entry = entries.get(id); if (!entry) fail('SKILL_PACKAGE_SKILL_UNAVAILABLE'); availableFor(entry.packageId, entry.lock.version, entry.lock.digest); return entry;};
      async function read(id, path) {
        const entry = selected(id), found = await verifyLockedSkillPackage(objects, entry.lock, entry.packageId);
        const value = path === undefined ? await found.catalog.read(entry.skill.id) : await found.catalog.resource(entry.skill.id, path);
        const file = found.inventory.find(f => f.path === `skills/${entry.skill.id}/${path ?? 'SKILL.md'}`);
        if (!file || value.sha256 !== file.sha256) fail('SKILL_PACKAGE_CONTENT_CHANGED');
        selected(id);
        return {...value, id, package: {id: entry.packageId, version: entry.lock.version, digest: entry.lock.digest}};
      }
      return {
        diagnostics,
        list: () => [...entries].filter(([, e]) => {try {availableFor(e.packageId, e.lock.version, e.lock.digest); return true;} catch {return false;}})
          .map(([id, e]) => ({id, name: e.skill.name, description: e.skill.description})),
        read: id => read(id), resource: (id, path) => read(id, path)
      };
    },
    close: () => db.close()
  };
}

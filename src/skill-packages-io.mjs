import {createHash} from 'node:crypto';
import {open, constants, readdir, lstat, realpath, mkdir, mkdtemp, rename, rm} from 'node:fs/promises';
import {resolve, join, dirname, relative} from 'node:path';
import {createSkillCatalog} from './skills.mjs';
import {safeDirectory} from './storage-files.mjs';

export const SKILL_PACKAGE_LIMITS = Object.freeze({files: 128, fileBytes: 65536, packageBytes: 2097152, depth: 8, skills: 16});
export const packageFail = code => {throw Object.assign(new Error(code), {code});};
export const packageHash = bytes => createHash('sha256').update(bytes).digest('hex');
export const packageId = id => typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(id);
export const packageVersion = version => typeof version === 'string' && /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/.test(version);
const segment = name => /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(name);
export function comparePackageVersions(a, b) {
  if (!packageVersion(a) || !packageVersion(b)) packageFail('SKILL_PACKAGE_VERSION_INVALID');
  const av = a.split('.').map(Number), bv = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (av[i] !== bv[i]) return av[i] > bv[i] ? 1 : -1;
  return 0;
}
export function normalizePackageMetadata(json) {
  if (!json || typeof json !== 'object' || Array.isArray(json) || !packageId(json.name) || !packageVersion(json.version) ||
      json.description !== undefined && (typeof json.description !== 'string' || Buffer.byteLength(json.description) > 1000 || /[\p{Cc}\p{Cf}]/u.test(json.description)) ||
      json.license !== undefined && (typeof json.license !== 'string' || json.license.length > 200 || /[\p{Cc}\p{Cf}]/u.test(json.license))) packageFail('SKILL_PACKAGE_METADATA_INVALID');
  return {id: json.name, version: json.version, description: json.description ?? '', license: json.license ?? null};
}
async function readBytes(root, path) {
  const target = resolve(root, path);
  const rel = relative(root, target);
  if (!rel || rel.startsWith('..') || rel.split('/').some(part => !segment(part)) || await realpath(target) !== target) packageFail('SKILL_PACKAGE_PATH_INVALID');
  const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await handle.stat({bigint: true});
    if (!before.isFile() || before.nlink !== 1n || before.size > BigInt(SKILL_PACKAGE_LIMITS.fileBytes)) packageFail('SKILL_PACKAGE_FILE_INVALID');
    const buffer = Buffer.alloc(SKILL_PACKAGE_LIMITS.fileBytes + 1);
    let size = 0;
    while (size < buffer.length) {const read = await handle.read(buffer, size, buffer.length - size); if (!read.bytesRead) break; size += read.bytesRead;}
    const after = await handle.stat({bigint: true}), named = await lstat(target, {bigint: true});
    if (size > SKILL_PACKAGE_LIMITS.fileBytes || BigInt(size) !== before.size ||
        ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].some(k => before[k] !== after[k] || after[k] !== named[k]) || await realpath(target) !== target) packageFail('SKILL_PACKAGE_CHANGED_DURING_READ');
    return buffer.subarray(0, size);
  } finally {await handle.close();}
}
function metadataFromBytes(bytes) {
  let value;
  try {value = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes));} catch {packageFail('SKILL_PACKAGE_METADATA_INVALID');}
  return normalizePackageMetadata(value);
}

// Discovery reads one metadata file only. It does not open SKILL.md, resources,
// package scripts, dependencies, modules or executable hooks.
export async function inspectSkillPackage({directory} = {}) {
  const root = await safeDirectory(directory);
  const metadata = metadataFromBytes(await readBytes(root, 'package.json'));
  return {schemaVersion: 'skill-package-inspection@1', profile: 'local-npm-skill-package@1', metadata,
    metadataStatus: 'valid', contentStatus: 'not-checked', bodyLoaded: false, execution: 'not-executed'};
}

async function collectFiles(root) {
  const files = []; let total = 0, entries = 0;
  async function walk(path, depth) {
    if (depth > SKILL_PACKAGE_LIMITS.depth) packageFail('SKILL_PACKAGE_DEPTH_LIMIT');
    for (const name of (await readdir(join(root, path))).sort()) {
      if (++entries > SKILL_PACKAGE_LIMITS.files * 2) packageFail('SKILL_PACKAGE_ENTRY_LIMIT');
      if (!segment(name)) packageFail('SKILL_PACKAGE_PATH_INVALID');
      const logical = path ? path + '/' + name : name, target = join(root, logical), stat = await lstat(target);
      if (stat.isSymbolicLink() || await realpath(target) !== target) packageFail('SKILL_PACKAGE_PATH_INVALID');
      if (stat.isDirectory()) {await walk(logical, depth + 1); continue;}
      if (!stat.isFile()) packageFail('SKILL_PACKAGE_FILE_INVALID');
      if (files.length >= SKILL_PACKAGE_LIMITS.files) packageFail('SKILL_PACKAGE_FILE_LIMIT');
      const bytes = await readBytes(root, logical); total += bytes.length;
      if (total > SKILL_PACKAGE_LIMITS.packageBytes) packageFail('SKILL_PACKAGE_BYTE_LIMIT');
      files.push({path: logical, bytes, sha256: packageHash(bytes)});
    }
  }
  await walk('', 0);
  return files;
}
export async function prepareSkillPackage(directory) {
  const root = await safeDirectory(directory), files = await collectFiles(root);
  const manifest = files.find(file => file.path === 'package.json');
  if (!manifest) packageFail('SKILL_PACKAGE_METADATA_REQUIRED');
  const metadata = metadataFromBytes(manifest.bytes);
  let catalog;
  try {catalog = await createSkillCatalog({root: join(root, 'skills'), maxBytes: SKILL_PACKAGE_LIMITS.fileBytes});}
  catch {packageFail('SKILL_PACKAGE_SKILLS_INVALID');}
  const skills = catalog.list();
  if (!skills.length || skills.length > SKILL_PACKAGE_LIMITS.skills) packageFail('SKILL_PACKAGE_SKILLS_INVALID');
  for (const skill of skills) {
    const method = await catalog.read(skill.id), frozen = files.find(file => file.path === `skills/${skill.id}/SKILL.md`);
    if (!frozen || method.sha256 !== frozen.sha256) packageFail('SKILL_PACKAGE_CHANGED_DURING_READ');
  }
  const inventory = files.map(({path, bytes, sha256}) => ({path, bytes: bytes.length, sha256}));
  const digest = packageHash(JSON.stringify({schemaVersion: 'skill-package-content@1', inventory}));
  return {metadata, digest, skills, inventory, files, catalog};
}
export async function checkSkillPackage({directory} = {}) {
  const checked = await prepareSkillPackage(directory);
  return {schemaVersion: 'skill-package-check@1', profile: 'local-npm-skill-package@1', metadata: checked.metadata,
    digest: checked.digest, skills: checked.skills, inventory: checked.inventory,
    contentStatus: 'validated', execution: 'not-executed'};
}
export async function verifyLockedSkillPackage(objects, lock, expectedId) {
  if (!lock || !packageVersion(lock.version) || !/^[a-f0-9]{64}$/.test(lock.digest)) packageFail('SKILL_PACKAGE_LOCK_INVALID');
  const found = await prepareSkillPackage(join(objects, lock.digest, 'content'));
  if (found.digest !== lock.digest || found.metadata.version !== lock.version || found.metadata.id !== expectedId) packageFail('SKILL_PACKAGE_CONTENT_CHANGED');
  return found;
}
async function syncDirectory(path) {const handle = await open(path, 'r'); try {await handle.sync();} finally {await handle.close();}}
export async function publishSkillPackage({objects, staging, prepared}) {
  await safeDirectory(objects); await safeDirectory(staging);
  const destination = join(objects, prepared.digest), stage = await mkdtemp(join(staging, 'package-'));
  try {
    const content = join(stage, 'content'); await mkdir(content, {mode: 0o700});
    for (const file of prepared.files) {
      const target = join(content, file.path);
      await mkdir(dirname(target), {recursive: true, mode: 0o700});
      const handle = await open(target, 'wx', 0o600);
      try {await handle.writeFile(file.bytes); await handle.sync();} finally {await handle.close();}
    }
    // All bytes and the original Skill loader are checked before visibility.
    const staged = await prepareSkillPackage(content);
    if (staged.digest !== prepared.digest) packageFail('SKILL_PACKAGE_STAGING_CHANGED');
    const directories = new Set([content, stage]);
    for (const file of prepared.files) for (let d = dirname(join(content, file.path)); d.startsWith(content); d = dirname(d)) directories.add(d);
    for (const dir of [...directories].sort((a, b) => b.length - a.length)) await syncDirectory(dir);
    try {await rename(stage, destination);} catch (error) {if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error;}
    await syncDirectory(objects);
    await verifyLockedSkillPackage(objects, {version: prepared.metadata.version, digest: prepared.digest}, prepared.metadata.id);
  } finally {await rm(stage, {recursive: true, force: true});}
}

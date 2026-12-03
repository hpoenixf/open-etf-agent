import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm, cp, writeFile, readFile, symlink, stat} from 'node:fs/promises';
import {resolve, join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {inspectSkillPackage, checkSkillPackage, openSkillPackageStore} from '../src/skill-packages.mjs';
import {prepareSkillPackage} from '../src/skill-packages-io.mjs';

const v1 = resolve('fixtures/skill-packages/v1'), v2 = resolve('fixtures/skill-packages/v2');
const skillId = 'synthetic-research/review-evidence';
async function fixture(t) {
  await mkdir('test-output', {recursive: true});
  const root = await mkdtemp(resolve('test-output/skill-packages-core-'));
  const store = await openSkillPackageStore({directory: join(root, 'store'), create: true});
  t.after(async () => {try {store.close();} catch {} await rm(root, {recursive: true, force: true});});
  return {root, store};
}
async function copyPackage(root, name = 'source', source = v1) {const target = join(root, name); await cp(source, target, {recursive: true}); return target;}
async function assertNoSentinel(directory) {await assert.rejects(stat(join(directory, 'script-executed')), {code: 'ENOENT'});}

test('discovery reads package metadata only, even when the body is invalid; scripts never run', async t => {
  const {root, store} = await fixture(t), source = await copyPackage(root);
  await writeFile(join(source, 'skills/review-evidence/SKILL.md'), Buffer.from([0xff, 0xfe, 0xfd]));
  const inspection = await inspectSkillPackage({directory: source});
  assert.equal(inspection.metadata.version, '1.0.0');
  assert.equal(inspection.bodyLoaded, false); assert.equal(inspection.contentStatus, 'not-checked');
  assert.equal(inspection.execution, 'not-executed');
  assert.equal(inspection.skills, undefined);
  await assert.rejects(checkSkillPackage({directory: source}), {code: 'SKILL_PACKAGE_SKILLS_INVALID'});
  const before = store.lock();
  await assert.rejects(store.install({source}), {code: 'SKILL_PACKAGE_SKILLS_INVALID'});
  assert.deepEqual(store.lock(), before); await assertNoSentinel(source);
});

test('install is disabled and exact-version enable exposes the existing catalog bytes', async t => {
  const {root, store} = await fixture(t), source = await copyPackage(root);
  const installed = await store.install({source});
  assert.equal((await checkSkillPackage({directory: source})).digest, installed.package.digest);
  assert.equal(installed.package.enabled, false);
  assert.deepEqual((await store.catalog()).list(), []);
  await assert.rejects(store.enable({id: 'synthetic-research'}), {code: 'SKILL_PACKAGE_EXACT_VERSION_REQUIRED'});
  await assert.rejects(store.enable({id: 'synthetic-research', version: '1.1.0'}), {code: 'SKILL_PACKAGE_VERSION_CONFLICT'});
  await store.enable({id: 'synthetic-research', version: '1.0.0'});
  const catalog = await store.catalog();
  assert.equal(catalog.list()[0].id, skillId); assert.equal(catalog.list()[0].text, undefined);
  const expected = await readFile(join(source, 'skills/review-evidence/SKILL.md'), 'utf8');
  assert.equal((await catalog.read(skillId)).text, expected);
  assert.equal((await catalog.read(skillId)).package.digest, installed.package.digest);
  assert.equal((await catalog.resource(skillId, 'checklist.txt')).text, await readFile(join(source, 'skills/review-evidence/checklist.txt'), 'utf8'));
  await writeFile(join(source, 'skills/review-evidence/checklist.txt'), 'mutated original package after install');
  assert.match((await catalog.resource(skillId, 'checklist.txt')).text, /Version one/);
  await assertNoSentinel(source);
  await assertNoSentinel(join(root, 'store/objects', installed.package.digest, 'content'));
});

test('same version cannot change its byte lock and bad upgrade leaves the active package intact', async t => {
  const {root, store} = await fixture(t), source = await copyPackage(root);
  await store.install({source: v1}); await store.enable({id: 'synthetic-research', version: '1.0.0'});
  const before = store.lock(), catalog = await store.catalog();
  assert.equal((await store.install({source: v1})).changed, false);
  await writeFile(join(source, 'skills/review-evidence/checklist.txt'), 'changed same version');
  await assert.rejects(store.install({source}), {code: 'SKILL_PACKAGE_VERSION_REBIND'});
  const broken = await copyPackage(root, 'broken-v2', v2);
  await writeFile(join(broken, 'skills/review-evidence/SKILL.md'), 'invalid metadata');
  await assert.rejects(store.upgrade({source: broken, expectedVersion: '1.0.0'}), {code: 'SKILL_PACKAGE_SKILLS_INVALID'});
  await assert.rejects(store.upgrade({source: v2, expectedVersion: '0.9.0'}), {code: 'SKILL_PACKAGE_VERSION_CONFLICT'});
  assert.deepEqual(store.lock(), before);
  assert.match((await catalog.read(skillId)).text, /version one/);
});

test('upgrade/rollback is atomic and stale catalogs are fenced on upgrade or disable', async t => {
  const {store} = await fixture(t);
  const installed = await store.install({source: v1}); await store.enable({id: 'synthetic-research', version: '1.0.0'});
  const old = await store.catalog();
  const upgraded = await store.upgrade({source: v2, expectedVersion: '1.0.0'});
  assert.equal(upgraded.package.enabled, true); assert.equal(upgraded.package.version, '1.1.0');
  assert.notEqual(upgraded.package.digest, installed.package.digest);
  assert.deepEqual(old.list(), []); await assert.rejects(old.read(skillId), {code: 'SKILL_PACKAGE_NOT_CURRENT'});
  const second = await store.catalog(); assert.match((await second.read(skillId)).text, /version two/);
  const rollback = await store.rollback({id: 'synthetic-research'});
  assert.equal(rollback.package.version, '1.0.0'); assert.equal(rollback.package.digest, installed.package.digest);
  assert.equal(rollback.package.installedVersions.length, 2);
  await assert.rejects(second.read(skillId), {code: 'SKILL_PACKAGE_NOT_CURRENT'});
  const restored = await store.catalog(); assert.match((await restored.read(skillId)).text, /version one/);
  store.disable({id: 'synthetic-research'});
  assert.deepEqual(restored.list(), []); await assert.rejects(restored.read(skillId), {code: 'SKILL_PACKAGE_NOT_CURRENT'});
  assert.equal(store.disable({id: 'synthetic-research'}).changed, false);
});

test('unsafe links, traversal and oversized resources cannot enter or escape the package', async t => {
  const {root, store} = await fixture(t), source = await copyPackage(root);
  const outside = join(root, 'outside.txt'); await writeFile(outside, 'outside bytes');
  await symlink(outside, join(source, 'skills/review-evidence/linked.txt'));
  assert.equal((await inspectSkillPackage({directory: source})).contentStatus, 'not-checked');
  await assert.rejects(store.install({source}), {code: 'SKILL_PACKAGE_PATH_INVALID'});
  assert.equal(store.lock().packages.length, 0);
  await rm(join(source, 'skills/review-evidence/linked.txt'));
  await writeFile(join(source, 'too-big.txt'), 'x'.repeat(65537));
  await assert.rejects(prepareSkillPackage(source), {code: 'SKILL_PACKAGE_FILE_INVALID'});
  await assert.rejects(store.install({source: root}), {code: 'SKILL_PACKAGE_SOURCE_STORE_OVERLAP'});
  await store.install({source: v1}); await store.enable({id: 'synthetic-research', version: '1.0.0'});
  const catalog = await store.catalog();
  for (const path of ['../package.json', '/etc/passwd', 'x/../../outside.txt', 'x\\outside.txt']) await assert.rejects(catalog.resource(skillId, path));
});

test('a corrupted enabled package is isolated while another enabled package stays usable', async t => {
  const {root, store} = await fixture(t), other = await copyPackage(root, 'other');
  const meta = JSON.parse(await readFile(join(other, 'package.json'), 'utf8')); meta.name = 'second-research';
  await writeFile(join(other, 'package.json'), JSON.stringify(meta));
  const installed = await store.install({source: v1}); await store.enable({id: 'synthetic-research', version: '1.0.0'});
  await store.install({source: other}); await store.enable({id: 'second-research', version: '1.0.0'});
  const before = store.lock();
  await writeFile(join(root, 'store/objects', installed.package.digest, 'content/skills/review-evidence/checklist.txt'), 'tampered');
  const catalog = await store.catalog();
  assert.deepEqual(catalog.list().map(s => s.id), ['second-research/review-evidence']);
  assert.deepEqual(catalog.diagnostics, [{packageId: 'synthetic-research', code: 'SKILL_PACKAGE_CONTENT_CHANGED'}]);
  assert.match((await catalog.read('second-research/review-evidence')).text, /version one/);
  assert.deepEqual(store.lock(), before, 'failure cannot silently alter state or enable an alternate version');
  const list = await store.list();
  assert.equal(list.packages.find(p => p.id === 'synthetic-research').availability, 'unavailable');
  assert.equal(list.packages.find(p => p.id === 'second-research').availability, 'ready');
  store.disable({id: 'synthetic-research'}); // Corrupt bytes cannot prevent withdrawal.
});

test('generation compare-and-swap rejects stale actions without lost updates', async t => {
  const {root, store} = await fixture(t), second = await openSkillPackageStore({directory: join(root, 'store')});
  t.after(() => second.close());
  await store.install({source: v1, expectedGeneration: 0});
  const generation = store.lock().generation;
  await second.enable({id: 'synthetic-research', version: '1.0.0', expectedGeneration: generation});
  assert.throws(() => store.disable({id: 'synthetic-research', expectedGeneration: generation}), {code: 'SKILL_PACKAGE_GENERATION_CONFLICT'});
  assert.equal(store.lock().packages[0].enabled, true);
  assert.equal(store.lock().generation, generation + 1);
  const reopened = await openSkillPackageStore({directory: join(root, 'store'), readOnly: true});
  try {
    assert.deepEqual(reopened.lock(), store.lock());
    assert.match((await (await reopened.catalog()).read(skillId)).text, /version one/);
    assert.throws(() => reopened.disable({id: 'synthetic-research'}), {code: 'SKILL_PACKAGE_STORE_READ_ONLY'});
  } finally {reopened.close();}
});

test('enable rechecks the exact verified version inside its transaction despite a matching future generation', async t => {
  const {root, store} = await fixture(t);
  await store.install({source: v1});
  await store.upgrade({source: v2, expectedVersion: '1.0.0'});
  await store.rollback({id: 'synthetic-research', version: '1.0.0'});
  const before = store.lock(), changed = structuredClone(before);
  changed.generation++;
  changed.packages[0].previousVersion = '1.0.0'; changed.packages[0].selectedVersion = '1.1.0';
  // enable has synchronously read v1, then yields while reopening its bytes.
  // Simulate another process committing an already installed/validated v2. The
  // caller's future generation deliberately matches that intervening commit.
  const pending = store.enable({id: 'synthetic-research', version: '1.0.0', expectedGeneration: changed.generation});
  const writer = new DatabaseSync(join(root, 'store/skill-packages.sqlite'));
  try {writer.exec('BEGIN IMMEDIATE'); writer.prepare('UPDATE package_state SET body=? WHERE id=1').run(JSON.stringify(changed)); writer.exec('COMMIT');}
  finally {writer.close();}
  await assert.rejects(pending, {code: 'SKILL_PACKAGE_VERSION_CONFLICT'});
  assert.equal(store.lock().packages[0].selectedVersion, '1.1.0');
  assert.equal(store.lock().packages[0].enabled, false, 'v2 was never approved by the v1 enable action');
  assert.equal(store.lock().generation, changed.generation);
});

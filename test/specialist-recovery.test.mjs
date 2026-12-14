import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  openSpecialistProfiles,
  recoverSpecialistProfiles
} from '../src/child/specialist-profiles.mts';
import { CLAIM_COMPARISON_METHOD } from '../src/child/runner.mts';
const canonical = (v) =>
  JSON.stringify(v, (_, x) =>
    x !== null && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .map((k) => [k, x[k]])
        )
      : x
  );
const hash = (v) => createHash('sha256').update(canonical(v)).digest('hex');
const input = {
  name: 'Synthetic',
  description: 'Synthetic only',
  enabled: true,
  method: CLAIM_COMPARISON_METHOD
};
async function fixture(t) {
  const root = await fs.mkdtemp(
    join(process.env.V027_TEST_ROOT ?? tmpdir(), 'specialist-recovery-')
  );
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const directory = join(root, 'profiles'),
    registration = join(root, '.profiles-registration'),
    options = { directory, projectId: 'synthetic', create: true };
  return { root, directory, registration, options, store: await openSpecialistProfiles(options) };
}
for (const point of ['prepare', 'seal', 'snapshot'])
  test(
    'publication failure at ' + point + ' preserves identity and supports safe retry',
    async (t) => {
      const f = await fixture(t),
        original = fs.link;
      let hits = 0;
      fs.link = async function (a, b) {
        const match =
          point === 'prepare'
            ? b.startsWith(join(f.registration, '.prepared-'))
            : b === join(point === 'seal' ? f.registration : f.directory, '00000002.json');
        if (match) {
          hits++;
          throw Object.assign(new Error('injected I/O failure'), { code: 'EIO' });
        }
        return original(a, b);
      };
      syncBuiltinESMExports();
      try {
        await assert.rejects(f.store.createProfile('stable', input), (e) => e.code === 'EIO');
      } finally {
        fs.link = original;
        syncBuiltinESMExports();
      }
      assert.equal(hits, 1);
      if (point === 'snapshot')
        await assert.rejects(
          openSpecialistProfiles(f.options),
          (e) => e.code === 'SPECIALIST_RECOVERY_NEEDED'
        );
      const reopened = await (
        point === 'snapshot' ? recoverSpecialistProfiles : openSpecialistProfiles
      )(f.options);
      assert.equal((await reopened.list()).profiles.length, point === 'snapshot' ? 1 : 0);
      const profile = await reopened.createProfile('stable', input);
      assert.equal(profile.revision, 1);
      assert.equal((await reopened.list()).profiles.length, 1);
      await assert.rejects(
        reopened.createProfile('stable', { ...input, name: 'different' }),
        (e) => e.code === 'SPECIALIST_CONFLICT'
      );
    }
  );
test('old orphan seal without matching prepared body remains fail closed', async (t) => {
  const f = await fixture(t);
  await f.store.createProfile('stable', input);
  const seal = JSON.parse(await fs.readFile(join(f.registration, '00000002.json')));
  await fs.unlink(join(f.registration, '.prepared-' + seal.stateSha256 + '.json'));
  await fs.unlink(join(f.directory, '00000002.json'));
  await assert.rejects(
    openSpecialistProfiles(f.options),
    (e) => e.code === 'SPECIALIST_HEAD_MISSING'
  );
  assert.equal(
    JSON.parse(await fs.readFile(join(f.registration, '00000002.json'))).stateSha256,
    seal.stateSha256
  );
});
test('mismatching prepared body cannot recover missing committed snapshot', async (t) => {
  const f = await fixture(t);
  await f.store.createProfile('stable', input);
  const seal = JSON.parse(await fs.readFile(join(f.registration, '00000002.json')));
  await fs.writeFile(join(f.registration, '.prepared-' + seal.stateSha256 + '.json'), '{}');
  await fs.unlink(join(f.directory, '00000002.json'));
  await assert.rejects(openSpecialistProfiles(f.options), (e) => e.code === 'SPECIALIST_FIELDS');
  await assert.rejects(fs.stat(join(f.directory, '00000002.json')), (e) => e.code === 'ENOENT');
});
test('generations and revisions cross 256 without resetting identities or deleting history', async (t) => {
  const f = await fixture(t);
  await f.store.createProfile('stable', input);
  let prior = JSON.parse(await fs.readFile(join(f.directory, '00000002.json')));
  for (let i = 3; i <= 256; i++) {
    const p = { ...prior.state.profiles[0], revision: i - 1 };
    delete p.contentSha256;
    p.contentSha256 = hash(p);
    const state = { ...prior.state, profiles: [p], ordinal: i, previousSha256: prior.stateSha256 };
    prior = { state, stateSha256: hash(state) };
    const name = String(i).padStart(8, '0') + '.json';
    await fs.writeFile(join(f.directory, name), canonical(prior) + '\n', { flag: 'wx' });
    await fs.writeFile(
      join(f.registration, name),
      canonical({ ordinal: i, stateSha256: prior.stateSha256 }) + '\n',
      { flag: 'wx' }
    );
  }
  const s = await openSpecialistProfiles(f.options);
  assert.equal((await s.updateProfile('stable', 255, { ...input, name: '256' })).revision, 256);
  assert.equal((await s.updateProfile('stable', 256, { ...input, name: '257' })).revision, 257);
  assert.equal((await s.removeProfile('stable', 257)).revision, 258);
  assert.equal((await s.readProfile('stable')).tombstone, true);
  assert.equal((await fs.readdir(f.directory)).filter((x) => !x.startsWith('.')).length, 259);
  assert.equal((await s.createProfile('stable', input)).tombstone, true);
  await assert.rejects(
    s.updateProfile('stable', Number.MAX_SAFE_INTEGER + 1, input),
    (e) => e.code === 'SPECIALIST_SELECTION'
  );
});
test('prepared symlink is never used as recovery authority', async (t) => {
  const f = await fixture(t);
  await f.store.createProfile('stable', input);
  const seal = JSON.parse(await fs.readFile(join(f.registration, '00000002.json'))),
    prepared = join(f.registration, '.prepared-' + seal.stateSha256 + '.json');
  await fs.rename(prepared, prepared + '-original');
  await fs.symlink(prepared + '-original', prepared);
  await fs.unlink(join(f.directory, '00000002.json'));
  await assert.rejects(openSpecialistProfiles(f.options));
  await assert.rejects(fs.stat(join(f.directory, '00000002.json')), (e) => e.code === 'ENOENT');
});
test('unsafe or noncanonical generation filenames reject without numeric aliasing', async (t) => {
  const f = await fixture(t);
  await fs.writeFile(join(f.registration, '9007199254740992.json'), '{}');
  await assert.rejects(openSpecialistProfiles(f.options), (e) => e.code === 'SPECIALIST_CORRUPT');
});

async function snapshotTree(root) {
  const result = {};
  async function walk(dir, prefix = '') {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const key = prefix + entry.name,
        path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path, key + '/');
      else
        result[key] = createHash('sha256')
          .update(await fs.readFile(path))
          .digest('hex');
    }
  }
  await walk(root);
  return result;
}
test('invalid later chain blocks all recovery writes, including an earlier valid prepared snapshot', async (t) => {
  const f = await fixture(t);
  await f.store.createProfile('stable', input);
  await f.store.updateProfile('stable', 1, { ...input, name: 'second' });
  await fs.unlink(join(f.directory, '00000002.json'));
  await fs.writeFile(join(f.directory, '00000003.json'), '{}');
  const before = await snapshotTree(f.root);
  await assert.rejects(recoverSpecialistProfiles(f.options), (e) => e.code === 'SPECIALIST_FIELDS');
  assert.deepEqual(await snapshotTree(f.root), before);
  await assert.rejects(
    openSpecialistProfiles({ ...f.options, create: false }),
    (e) => e.code === 'SPECIALIST_FIELDS'
  );
  assert.deepEqual(await snapshotTree(f.root), before);
});
test('ordinary open create:true, open create:false and existing read handles never repair', async (t) => {
  const f = await fixture(t);
  await f.store.createProfile('stable', input);
  await fs.unlink(join(f.directory, '00000002.json'));
  const before = await snapshotTree(f.root);
  for (const run of [
    () => openSpecialistProfiles({ ...f.options, create: false }),
    () => openSpecialistProfiles(f.options),
    () => f.store.list(),
    () => f.store.readProfile('stable')
  ]) {
    await assert.rejects(run(), (e) => e.code === 'SPECIALIST_RECOVERY_NEEDED');
    assert.deepEqual(await snapshotTree(f.root), before);
  }
  const s = await recoverSpecialistProfiles(f.options);
  assert.equal(s.recovery.repairedCount, 1);
  assert.equal((await s.readProfile('stable')).revision, 1);
  assert.deepEqual((await recoverSpecialistProfiles(f.options)).recovery, {
    repairedCount: 0,
    alreadyPresentCount: 0
  });
});
test('explicit concurrent exact recovery keeps the sealed identity', async (t) => {
  const f = await fixture(t);
  await f.store.createProfile('stable', input);
  const original = await fs.readFile(join(f.directory, '00000002.json'));
  await fs.unlink(join(f.directory, '00000002.json'));
  const results = await Promise.allSettled([
    recoverSpecialistProfiles(f.options),
    recoverSpecialistProfiles(f.options)
  ]);
  assert.ok(results.some((x) => x.status === 'fulfilled'));
  assert.deepEqual(await fs.readFile(join(f.directory, '00000002.json')), original);
  assert.equal((await (await openSpecialistProfiles(f.options)).readProfile('stable')).revision, 1);
});

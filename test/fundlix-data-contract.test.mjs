import './data/contract.mjs';
import './data/holdings.mjs';
import './data/boc-fx.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFund } from '@fundlix/data';

const input = 'fixtures/fund-observations.v1.json';
const { query, observations } = JSON.parse(readFileSync(input, 'utf8'));
const run = (...args) =>
  spawnSync(process.execPath, ['node_modules/.bin/fundlix-data', ...args], {
    encoding: 'utf8',
    env: {}
  });

test('the standard lockfile installs the exact public Data package and exposes its CLI', () => {
  const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
  const name = '@fundlix/data';
  const version = manifest.optionalDependencies[name];
  assert.equal(manifest.dependencies[name], undefined);
  assert.equal(lock.packages[''].optionalDependencies[name], version);
  const pkg = lock.packages['node_modules/' + name];
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.equal(pkg.optional, true);
  assert.equal(pkg.version, version);
  assert.equal(pkg.resolved, 'https://registry.npmjs.org/@fundlix/data/-/data-' + version + '.tgz');
  assert.match(pkg.integrity, /^sha512-/);
  assert.equal(manifest.scripts.data, 'fundlix-data');
  assert.deepEqual(Object.keys(pkg.dependencies ?? {}), []);
});

test('host reads the bundled offline example and selects only the explicit replacement source', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'data source '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'my rows.json');
  const custom = [
    { ...observations[0], value: '0', source: { ...observations[0].source, provider: 'local' } }
  ];
  const read = () => run('--input', input, '--source', path);
  assert.deepEqual(JSON.parse(run().stdout), await readFund(query, observations));
  writeFileSync(path, JSON.stringify(custom));
  const result = JSON.parse(read().stdout);
  assert.equal(result.observation.value, '0');
  assert.equal(result.observation.source.provider, 'local');
  writeFileSync(path, '[]');
  assert.equal(JSON.parse(read().stdout).status, 'missing');
  for (const bad of [
    'secret-value',
    JSON.stringify([...custom, ...custom]),
    ' '.repeat(131073),
    JSON.stringify([{ ...custom[0], apiKey: 'secret-value' }])
  ]) {
    writeFileSync(path, bad);
    const error = read();
    assert.equal(error.status, 1);
    assert.equal(error.stdout, '');
    assert.doesNotMatch(error.stderr, /secret-value/);
  }
  assert.equal(run('--source', path).status, 1);
  const history = JSON.parse(run('--input', input, '--from', '2028-02-28').stdout);
  assert.deepEqual(
    history.days.map((day) => day.status),
    ['missing', 'available']
  );
  assert.equal(history.latestAvailable.value, observations[0].value);
});

test('a callback sees only the validated query and cannot bypass the disclosure date', async () => {
  let calls = 0;
  const source = async (q) => {
    calls++;
    assert.ok(Object.isFrozen(q) && Object.isFrozen(q.fund));
    assert.deepEqual(q, { ...query, knownBy: query.on });
    return observations;
  };
  await assert.rejects(readFund({ ...query, account: 'private' }, source), /INVALID_CONTRACT/);
  const report = await readFund({ ...query, knownBy: query.on }, source);
  assert.equal(calls, 1);
  assert.equal(report.status, 'not-yet-disclosed');
  assert.equal(report.observation.value, null);
  await assert.rejects(
    readFund(query, () => {
      throw Error('secret-value');
    }),
    { message: 'FUND_DATA_SOURCE_FAILED' }
  );
  await assert.rejects(
    readFund(query, () => [{}]),
    /INVALID_CONTRACT/
  );
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../packages/data-bridge/', import.meta.url));
const api = () => import('../packages/data-bridge/index.mjs');
const on = '2028-02-29';
const cap = {
  metric: randomUUID(),
  title: '每日流量',
  revision: '1',
  subject: 'demo',
  unit: 'shares',
  currency: null,
  basis: 'daily'
};
const row = {
  observedOn: on,
  disclosedOn: '2028-03-01',
  value: '0',
  source: { provider: 'demo', reference: 'synthetic:demo', identityEvidence: 'synthetic' }
};
function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'bridge-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
test('1.1 offline tarball in an empty application', (t) => {
  const cwd = temp(t);
  const npm = (...args) =>
    execFileSync(
      'npm',
      args.concat('--ignore-scripts', '--offline', '--no-audit', '--no-fund', '--silent'),
      { cwd, encoding: 'utf8' }
    ).trim();
  const pack = npm('pack', root);
  writeFileSync(join(cwd, 'package.json'), '{"private":true}');
  npm('install', './' + pack);
  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
 import {createBridge,localProvider} from '@fundlix/data-bridge';
 import schema from '@fundlix/data-bridge/contract' with {type:'json'};
 import {readFileSync} from 'node:fs';
 import assert from 'node:assert/strict';
 assert.equal(schema.properties.on.format,'date');
 const file=JSON.parse(readFileSync('node_modules/@fundlix/data-bridge/example.json'));
 const b=createBridge({mine:localProvider(file)});
 assert.equal((await b.query(b.search()[0].handle,{on:'2028-02-29'})).value,'1.2345');
 assert.deepEqual(Object.keys(JSON.parse(readFileSync('package-lock.json')).packages).sort(),['','node_modules/@fundlix/data-bridge']);
 `
    ],
    { cwd }
  );
});
test('1.2 refresh, isolation, stale handles and redacted failure', async () => {
  const { createBridge } = await api();
  let other = 0;
  const b = createBridge({
    a: {
      capabilities: [cap],
      query() {
        throw Error('private');
      }
    },
    b: {
      capabilities: [cap],
      query() {
        other++;
        return [row];
      }
    }
  });
  const [a, second] = b.search('流量');
  assert.equal(b.describe(second.handle).connection, 'b');
  await assert.rejects(b.query(a.handle, { on }), /^Error: SOURCE_FAILED$/);
  assert.equal(other, 0);
  const metric = randomUUID();
  b.refresh({
    b: {
      capabilities: [{ ...cap, metric }],
      query() {
        other++;
        return [row];
      }
    }
  });
  await assert.rejects(b.query(second.handle, { on }), /UNKNOWN_HANDLE/);
  assert.equal(other, 0);
  assert.equal((await b.query(b.search(metric)[0].handle, { on })).metric, metric);
});
test('2.1 zero, cutoff, strict dates, source projection and duplicate rejection', async () => {
  const { createBridge } = await api();
  let rows = [{ ...row, private: 'secret', source: { ...row.source, key: 'secret' } }];
  const b = createBridge({ local: { capabilities: [cap], query: () => rows } });
  const query = (args = { on }) => b.query(b.search()[0].handle, args);
  const result = await query({ on, knownBy: '2028-03-01' });
  assert.equal(result.value, '0');
  assert.deepEqual(result.source, row.source);
  assert.ok(!JSON.stringify(result).includes('secret'));
  assert.equal((await query({ on, knownBy: on })).value, null);
  rows = [{ ...row, disclosedOn: null }];
  assert.equal((await query({ on, knownBy: on })).status, 'not-yet-disclosed');
  rows = [];
  assert.equal((await query()).status, 'missing');
  for (const args of [{ on: '2027-02-29' }, { on, extra: true }, { on, knownBy: 'bad' }])
    await assert.rejects(query(args), /INVALID_QUERY/);
  for (rows of [
    [row, row],
    [{ ...row, observedOn: '2028-02-28' }],
    [{ ...row, value: 0 }],
    [{ ...row, value: '1e2' }],
    [{ ...row, source: {} }]
  ])
    await assert.rejects(query(), /INVALID_RESULT/);
});
test('2.2 CLI catalog, exact selection and bounded file errors', (t) => {
  const file = join(temp(t), 'input.json');
  const run = (...args) =>
    execFileSync(process.execPath, [join(root, 'cli.mjs'), file, ...args], {
      encoding: 'utf8',
      stdio: 'pipe'
    });
  writeFileSync(file, JSON.stringify([{ ...cap, rows: [row] }]));
  assert.equal(JSON.parse(run())[0].metric, cap.metric);
  assert.deepEqual(JSON.parse(run(cap.metric, on)).source, row.source);
  assert.equal(JSON.parse(run(cap.metric, '2028-02-28')).status, 'missing');
  assert.throws(() => run('unknown', on), /UNKNOWN_METRIC/);
  for (const data of ['secret', ' '.repeat(131072) + '[]']) {
    writeFileSync(file, data);
    assert.throws(
      () => run(),
      (e) => e.stderr.trim() === 'INVALID_FILE'
    );
  }
});
test('2.3 Data 1.x identity and status cannot silently change meaning', async () => {
  const { createBridge } = await api();
  const source = { ...row.source, identityEvidence: 'verified-response' };
  let response = { ...row, source, status: 'available' };
  const b = createBridge({ sdk: { capabilities: [cap], query: () => [response] } });
  const read = () => b.query(b.search()[0].handle, { on });
  assert.deepEqual((await read()).source, source);
  for (const status of ['forbidden', 'stale', 'missing']) {
    response = { ...row, status };
    await assert.rejects(read(), /INVALID_RESULT/);
  }
});

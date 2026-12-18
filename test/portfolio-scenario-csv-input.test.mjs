import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

// The four synthetic holdings from docs/portfolio-scenarios.md, as logical lines.
const lines = [
  'fundCode,bucket,navDate,marketValueCny',
  '000001,synthetic-equity,2030-01-31,40000.00',
  '000002,synthetic-gold,2030-01-30,20000.00',
  '000003,synthetic-bond,2030-01-31,30000.00',
  '000004,synthetic-cash,2030-01-31,10000.00'
];
const lf = Buffer.from(lines.join('\n') + '\n', 'utf8');
const windows = Buffer.concat([
  Buffer.from([0xef, 0xbb, 0xbf]),
  Buffer.from(lines.join('\r\n') + '\r\n', 'utf8')
]);
// Same logical data with one malformed UTF-8 sequence inside a text cell.
const malformed = Buffer.concat([
  Buffer.from(lines.slice(0, 2).join('\n') + '\n000002,synthetic-', 'utf8'),
  Buffer.from([0xc3, 0x28]),
  Buffer.from('gold,2030-01-30,20000.00\n' + lines.slice(3).join('\n') + '\n', 'utf8')
]);
const command = fileURLToPath(new URL('../src/portfolio-scenario-cli.mjs', import.meta.url));
const fixture = JSON.parse(
  await readFile(new URL('../fixtures/portfolio-scenarios.json', import.meta.url), 'utf8')
);

function fundCodes(value, found = new Set()) {
  if (Array.isArray(value)) for (const item of value) fundCodes(item, found);
  else if (value && typeof value === 'object')
    for (const [key, item] of Object.entries(value)) {
      if (key === 'fundCode') found.add(item);
      else if (key === 'fundCodes') for (const code of item) found.add(code);
      else fundCodes(item, found);
    }
  return found;
}

test('LF and BOM + CRLF holdings CSV give byte-identical scenario reports; malformed UTF-8 is refused', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'scenario-csv-input-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const options = ['--csv-stdin', '--as-of', '2030-01-31', '--total-cny', '100000.00'];
  const inputs = [];
  for (const [flag, key] of [
    ['composition', 'compositions'],
    ['factors', 'riskFactors'],
    ['scenarios', 'scenarios']
  ]) {
    const path = join(dir, key + '.json'),
      contents = JSON.stringify(fixture[key]);
    await writeFile(path, contents, { mode: 0o600 });
    options.push('--' + flag, path);
    inputs.push([path, contents]);
  }
  const run = (args, input) => spawnSync(process.execPath, [command, ...args], { input });

  assert.equal(windows.subarray(0, 3).toString('hex'), 'efbbbf');
  assert.ok(windows.includes(Buffer.from('\r\n')));
  assert.ok(!lf.includes(Buffer.from('\r')));

  const fromLf = run(options, lf);
  assert.equal(fromLf.status, 0, fromLf.stderr.toString());
  assert.equal(fromLf.stderr.length, 0);
  const fromWindows = run(options, windows);
  assert.equal(fromWindows.status, 0, fromWindows.stderr.toString());
  assert.equal(fromWindows.stderr.length, 0);
  assert.ok(fromLf.stdout.length > 0);
  assert.deepEqual(fromWindows.stdout, fromLf.stdout);

  const report = JSON.parse(fromLf.stdout.toString('utf8'));
  assert.deepEqual(
    report.comparisons.map((row) => row.portfolioImpactCents),
    [-1010000, 503000]
  );
  assert.deepEqual([...fundCodes(report)].sort(), ['000001', '000002', '000003', '000004']);

  const out = join(dir, 'report');
  const before = (await readdir(dir)).sort();
  const refused = run([...options, '--out', out], malformed);
  assert.equal(refused.status, 1);
  assert.equal(refused.stdout.length, 0);
  assert.match(refused.stderr.toString('utf8'), /^INVALID_STATEMENT_CSV\n/);
  assert.deepEqual((await readdir(dir)).sort(), before);
  assert.ok(!before.includes('report'));

  for (const [path, contents] of inputs) assert.equal(await readFile(path, 'utf8'), contents);
});

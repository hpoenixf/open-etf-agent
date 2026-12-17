import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, mkdtemp, writeFile, rm, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { analyzePortfolioScenarios } from '../src/portfolio-ledger/scenarios.mts';
import { renderPortfolioScenarioHtml } from '../src/portfolio-ledger/scenario-export.mts';

const fixture = JSON.parse(
  await readFile(new URL('../fixtures/portfolio-scenarios.json', import.meta.url), 'utf8')
);
const command = fileURLToPath(new URL('../src/portfolio-scenario-cli.mjs', import.meta.url));
const csv =
  'fundCode,bucket,navDate,marketValueCny\n000001,synthetic-equity,2030-01-31,40000.00\n000002,synthetic-gold,2030-01-30,20000.00\n000003,synthetic-bond,2030-01-31,30000.00\n000004,synthetic-cash,2030-01-31,10000.00\n';
const digest = (b) => createHash('sha256').update(b).digest('hex');
test('raw holdings CSV → checked projection, scenario, private JSON/CSV/HTML; no database or model', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'public-scenario-'));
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
  const out = join(dir, 'report');
  function run(args, raw = csv) {
    return spawnSync(process.execPath, [command, ...args], { input: raw, encoding: 'utf8' });
  }
  const futureCsv = csv.replace('2030-01-31,40000.00', '2030-02-01,40000.00');
  const rejected = run([...options, '--out', out], futureCsv);
  assert.equal(rejected.status, 1);
  assert.equal(rejected.stdout, '');
  assert.match(rejected.stderr, /^INVALID_STATEMENT_ROW\n/);
  assert.ok(!(await readdir(dir)).includes('report'));

  // The same destination and a NAV on the snapshot date are valid.
  const cli = run([...options, '--out', out]);
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(cli.stderr, '');
  const receipt = JSON.parse(cli.stdout);
  const payload = await readFile(join(out, 'report.json'), 'utf8');
  const plain = run(options);
  assert.equal(plain.status, 0, plain.stderr);
  assert.equal(plain.stdout, payload);
  const report = JSON.parse(payload);
  assert.deepEqual(
    report.comparisons.map((row) => row.portfolioImpactCents),
    [-1010000, 503000]
  );
  assert.equal(report.comparisons[0].portfolioReturnBps, -1010);
  assert.equal(report.comparisons[0].postScenarioTotalCents, 8990000);
  assert.equal(report.comparisons[0].coverage.calculatedBps, 10000);
  assert.equal(report.valuation.latestNavDate, '2030-01-31');
  assert.equal(report.valuation.mixedNavDates, true);
  const equity = report.comparisons[0].contributions.find((row) => row.assetId === 'DEMO:EQUITY');
  assert.deepEqual(
    [equity.localImpactCents, equity.fxImpactCents, equity.interactionAndRoundingCents],
    [-800000, -200000, 40000]
  );
  for (const file of receipt.files)
    assert.equal(digest(await readFile(join(out, file.name))), file.sha256);
  const names = (await readdir(out)).sort();
  assert.deepEqual(names, ['manifest.json', 'report.csv', 'report.html', 'report.json']);
  const before = new Map(
    await Promise.all(names.map(async (name) => [name, await readFile(join(out, name))]))
  );
  const manifest = JSON.parse(before.get('manifest.json').toString('utf8'));
  assert.deepEqual(manifest.files, receipt.files);

  const changedCsv = csv.replace('40000.00', '39000.00').replace('10000.00', '11000.00');
  const changed = run(options, changedCsv);
  assert.equal(changed.status, 0, changed.stderr);
  assert.notDeepEqual(JSON.parse(changed.stdout), report);

  const refused = run([...options, '--out', out], changedCsv);
  assert.equal(refused.status, 1);
  assert.equal(refused.stdout, '');
  assert.match(refused.stderr, /^EEXIST\n/);
  assert.deepEqual((await readdir(out)).sort(), names);
  for (const [name, bytes] of before) {
    const after = await readFile(join(out, name));
    assert.deepEqual(after, bytes, name);
    assert.equal(digest(after), digest(bytes), name);
  }
  assert.match(
    run(options, csv.replace('40000.00', '40000.01')).stderr,
    /STATEMENT_TOTAL_MISMATCH/
  );
  assert.match(
    run(options, csv.replace('marketValueCny', 'expectedReturn')).stderr,
    /INVALID_STATEMENT_CSV/
  );
  assert.match(run([...options, '--statement', '/different']).stderr, /INVALID_ARGUMENTS/);
  for (const [path, contents] of inputs) assert.equal(await readFile(path, 'utf8'), contents);
});
test('missing information is not a zero; total portfolio result stays unknown and contributors are escaped', () => {
  const input = structuredClone(fixture);
  delete input.riskFactors[2].modifiedDurationYears;
  input.riskFactors[0].label = '<test-label>';
  const r = analyzePortfolioScenarios(input),
    row = r.comparisons[0];
  assert.equal(row.status, 'partial');
  assert.equal(row.coverage.calculatedBps, 7000);
  assert.equal(row.knownImpactCents, -860000);
  assert.equal(row.knownContributionBps, -860);
  assert.equal(row.portfolioImpactCents, null);
  assert.deepEqual(
    row.uncovered.map((x) => [x.assetId, x.reason, x.valueCents]),
    [['DEMO:BOND', 'MISSING_MODIFIED_DURATION', 3000000]]
  );
  assert.match(renderPortfolioScenarioHtml(r), /&lt;test-label&gt;/);
  const future = structuredClone(fixture);
  future.riskFactors[0].asOf = '2031-01-01';
  assert.throws(() => analyzePortfolioScenarios(future), /INVALID_PORTFOLIO_FACTORS/);
});
test('half cents round symmetrically; a withheld composition is not silently rescaled', () => {
  const f = structuredClone(fixture);
  f.statement.holdings = [{ ...f.statement.holdings[0], valueCents: 1 }];
  f.statement.declaredTotalCents = 1;
  f.riskFactors[0].currency = 'CNY';
  f.scenarios = [
    { ...f.scenarios[0], equityBps: -5000 },
    { ...f.scenarios[1], equityBps: 5000 }
  ];
  assert.deepEqual(
    analyzePortfolioScenarios(f).comparisons.map((r) => r.knownImpactCents),
    [-1, 1]
  );
  f.compositions = [];
  assert.equal(analyzePortfolioScenarios(f).comparisons[0].status, 'not-calculable');
});

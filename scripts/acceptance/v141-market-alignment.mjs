import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {sealDataset} from '../../src/financial-chart-input.mjs';
import {compileFinancialChart} from '../../src/financial-chart.mjs';
import {crossMarket, lateQuote, missingNav} from '../../fixtures/market-alignment/scenarios.mjs';

// Public synthetic input -> separate CLI process -> chart compiler -> durable
// JSON/CSV readback. No network, model, production workspace or paid evaluation.
const directory = await mkdtemp(join(tmpdir(), 'open-etf-v141-'));
const cli = fileURLToPath(new URL('../../src/market-alignment-cli.mjs', import.meta.url));
const baseline = fileURLToPath(new URL('../../fixtures/market-alignment/cross-market.json', import.meta.url));
function invoke(path, format = 'json') {
  const result = spawnSync(process.execPath, [cli, '--input', path, '--format', format], {encoding: 'utf8', timeout: 20000, maxBuffer: 4 * 1024 * 1024});
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}
const json = invoke(baseline), result = JSON.parse(json);
assert.equal(result.comparison.status, 'qualified');
assert.equal(result.comparison.returns.difference, -0.005);
assert.equal(result.frames[0].left.observation.tradingDate, '2026-11-23');
assert.equal(result.frames[0].right.observation.tradingDate, '2026-11-24');
assert.equal(result.frames.at(-1).left.observation.tradingDate, '2026-11-25');
assert.ok(result.frames.at(-1).warnings.includes('left:same-session-carried-forward'));
assert.equal(invoke(baseline), json);
const csv = invoke(baseline, 'csv');
assert.equal(csv.trim().split('\n').length, 9);
const runId = 'synthetic-v141-chart';
const sealed = sealDataset(result.chart.dataset, runId);
const receipts = new Map(sealed.receipts.map(receipt => [receipt.receiptId, receipt]));
const chart = await compileFinancialChart({runId, selection: {kind: sealed.kind, receiptIds: [...receipts.keys()]},
  readCommittedEvidence: async ({receiptId}) => receipts.get(receiptId)});
assert.equal(chart.kind, 'financial-multi-line');
assert.deepEqual(chart.series[1].values, [0, 1, 2, 2.5]);
const scenarios = [
  ['late-quote', lateQuote(), value => assert.equal(value.frames[1].right.reason, 'quote-not-known-at-cutoff')],
  ['missing-nav', missingNav(), value => assert.equal(value.frames[1].right.reason, 'nav-not-published')],
  ['strict-time', {...crossMarket(), policy: {...crossMarket().policy, timeAlignment: 'strict'}}, value => {
    assert.equal(value.comparison.returns, null); assert.equal(value.chart.dataset, null);
  }],
  ['currency-mismatch', (() => {const value = crossMarket(); value.right.instrument.currency = 'CNY'; return value;})(), value => {
    assert.equal(value.comparison.status, 'incomparable'); assert.equal(value.chart.dataset, null);
  }],
];
for (const [name, input, check] of scenarios) {
  const path = join(directory, name + '.json');
  await writeFile(path, JSON.stringify(input));
  check(JSON.parse(invoke(path)));
}
const artifacts = {'comparison.json': json, 'comparison.csv': csv, 'chart-spec.json': JSON.stringify(chart, null, 2) + '\n'};
const hashes = {};
for (const [name, bytes] of Object.entries(artifacts)) {
  const path = join(directory, name);
  await writeFile(path, bytes);
  assert.equal(await readFile(path, 'utf8'), bytes);
  hashes[name] = createHash('sha256').update(bytes).digest('hex');
}
process.stdout.write(JSON.stringify({schemaVersion: 'v141-acceptance@1', passed: true,
  mode: 'synthetic-provider-free', scenarios: 7, directory, inputSha256: result.inputSha256, artifacts: hashes,
  observations: {alignedFrames: 4, comparison: result.comparison.status, periodReturnDifference: -0.005,
    chart: chart.kind, lateQuoteExcluded: true, missingNavPreserved: true, replayByteIdentical: true,
    currencyMismatchBlocked: true, strictTimeMismatchBlocked: true}}, null, 2) + '\n');

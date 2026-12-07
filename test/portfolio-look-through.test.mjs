import test from 'node:test';
import assert from 'node:assert/strict';
import { projectPortfolioLookThrough as project } from '../src/portfolio-ledger/portfolio-look-through.mjs';
const statement = (a, b) => ({
  schemaVersion: 'fund-valuation-statement@1',
  asOf: '2026-11-29',
  currency: 'CNY',
  declaredTotalCents: a + b,
  holdings: [
    { fundCode: '000010', bucket: 'synthetic-growth', navDate: '2026-11-27', valueCents: a },
    { fundCode: '000020', bucket: 'synthetic-growth', navDate: '2026-11-29', valueCents: b }
  ]
});
const item = (assetId, weightBps) => ({ assetId, weightBps });
const composition = (fundCode, asOf, ...exposures) => ({ fundCode, asOf, exposures });
const values = [
  composition('000010', '2026-09-30', item('DEMO:A', 8000), item('DEMO:B', 2000)),
  composition('000020', '2026-10-30', item('DEMO:A', 1000), item('DEMO:C', 9000))
];

test('same bucket but different fund weights changes underlying overlap without revealing positions', () => {
  const first = project(statement(750, 250), values),
    second = project(statement(250, 750), values);
  assert.equal(first.exposures.find((x) => x.assetId === 'DEMO:A').weightBps, 6250);
  assert.equal(second.exposures.find((x) => x.assetId === 'DEMO:A').weightBps, 2750);
  assert.deepEqual(first.compositionDates, { earliest: '2026-09-30', latest: '2026-10-30' });
  assert.deepEqual(first.navDates, { earliest: '2026-11-27', latest: '2026-11-29', mixed: true });
  assert.equal(first.coverage.mappedBps, 10000);
  assert.doesNotMatch(JSON.stringify(first), /000010|000020|valueCents|fundCode/);
});
test('missing fund and partial disclosure remain separate and never get scaled up', () => {
  const r = project(statement(750, 250), [
    composition('000010', '2026-09-30', item('DEMO:A', 4000))
  ]);
  assert.deepEqual(r.coverage, {
    mappedBps: 3000,
    unmappedFundBps: 2500,
    undisclosedWithinMappedFundsBps: 4500
  });
  assert.deepEqual(r.exposures, [item('DEMO:A', 3000)]);
});
test('rounding preserves 10,000 bps and tie breaks are stable', () => {
  const v = [composition('000010', '2026-09-30', item('DEMO:B', 5000), item('DEMO:A', 5000))];
  const r = project(statement(1, 2), v);
  assert.deepEqual(
    r,
    project(statement(1, 2), [composition('000010', '2026-09-30', ...v[0].exposures.toReversed())])
  );
  assert.equal(
    r.exposures.reduce((s, x) => s + x.weightBps, 0) + r.coverage.unmappedFundBps,
    10000
  );
});
test('no usable disclosure is not complete coverage', () => {
  const r = project(statement(1, 2), [composition('000010', '2026-09-30')]);
  assert.deepEqual(r.compositionDates, { earliest: null, latest: null });
  assert.equal(r.coverage.mappedBps, 0);
  assert.deepEqual(r.exposures, []);
});
test('rejects look-ahead, duplicate assets / funds and overweight composition', () => {
  for (const x of [
    [composition('000010', '2026-11-30', item('DEMO:A', 1000))],
    [values[0], values[0]],
    [composition('000010', '2026-09-30', item('DEMO:A', 5000), item('DEMO:A', 5000))],
    [composition('000010', '2026-09-30', item('DEMO:A', 6000), item('DEMO:B', 5000))]
  ])
    assert.throws(() => project(statement(1, 2), x), /INVALID_PORTFOLIO_COMPOSITION/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  inspectPortfolioInput,
  portfolioOverview,
  portfolioDiff,
  decimal,
  formatDecimal,
  roundRatio,
  portfolioLookThrough
} from '../src/portfolio-ledger/model.mjs';
const fixture = async (name) =>
  JSON.parse(
    await readFile(
      new URL('../fixtures/portfolio-ledger/' + name + '.json', import.meta.url),
      'utf8'
    )
  );
test('missing statement values stay unknown even if shares and NAV could calculate a number', async () => {
  const input = await fixture('january');
  input.accounts[0].positions[0].valueCents = null;
  const checked = inspectPortfolioInput(input),
    view = portfolioOverview(checked.input, 'synthetic-version');
  assert.equal(view.reconciliation.knownTotalCents, 120000);
  assert.equal(view.reconciliation.declaredTotalCents, 220000);
  assert.equal(view.reconciliation.status, 'incomplete');
  assert.equal(view.reconciliation.accounts[0].unallocatedCents, 100000);
  assert.equal(view.complete, false);
  assert.equal(view.allocation, null);
  assert.equal(view.knownValueAllocation.complete, false);
  assert.equal(view.rows[0].valueCents, null);
  const look = portfolioLookThrough(
    checked.input,
    'synthetic-version',
    await fixture('compositions')
  );
  assert.equal(look.status, 'partial');
  assert.equal(look.totalPortfolioWeightsAvailable, false);
});
test('preflight refuses unexplained total mismatch, duplicate account/position and future NAV', async () => {
  for (const change of [
    (x) => x.accounts[0].declaredTotalCents++,
    (x) => x.accounts.push(x.accounts[0]),
    (x) => x.accounts[0].positions.push(x.accounts[0].positions[0]),
    (x) => (x.accounts[0].positions[0].navDate = '2031-01-01'),
    (x) => (x.accounts[0].positions[0].nav = 'NaN'),
    (x) => (x.accounts[0].positions[0].units = '1e5'),
    (x) => (x.accounts[0].positions[0].units = '0.000000001'),
    (x) => (x.accounts[1].positions[0].bucket = 'different')
  ]) {
    const input = await fixture('january');
    change(input);
    assert.throws(() => inspectPortfolioInput(input));
  }
});
test('decimal arithmetic and the explicit residual keep half-cent rounding reconciled', async () => {
  assert.equal(formatDecimal(decimal('123.00010000')), '123.0001');
  assert.equal(roundRatio(-5n, 10n), -1);
  const a = await fixture('january'),
    b = structuredClone(a);
  b.asOf = '2030-02-01';
  b.accounts[0].positions[0].units = '1000.001';
  b.accounts[0].positions[0].nav = '1.000001';
  b.accounts[0].positions[0].valueCents = 100001;
  b.accounts[0].declaredTotalCents = 140001;
  const diff = portfolioDiff({ versionId: 'a', input: a }, { versionId: 'b', input: b });
  assert.equal(diff.totalDeltaCents, 1);
  assert.equal(
    diff.totalDeltaCents,
    diff.shareChangeCents + diff.valuationChangeCents + diff.residualChangeCents
  );
});
test('legacy v1.0.14 statement remains importable with shares and NAV explicitly unknown', () => {
  const old = {
    schemaVersion: 'fund-valuation-statement@1',
    asOf: '2030-01-01',
    currency: 'CNY',
    declaredTotalCents: 100,
    holdings: [{ fundCode: '000001', bucket: 'equity', valueCents: 100, navDate: '2030-01-01' }]
  };
  const out = inspectPortfolioInput(old);
  assert.equal(out.reconciliation.status, 'reconciled');
  assert.deepEqual(
    out.anomalies.map((a) => a.code),
    ['MISSING_NAV', 'MISSING_UNITS']
  );
  assert.equal(out.input.accounts[0].positions[0].units, null);
});
test('two incomplete snapshots with identical known rows cannot imply a complete portfolio delta', async () => {
  const a = await fixture('january'),
    b = await fixture('february');
  a.complete = false;
  b.complete = false;
  const diff = portfolioDiff({ versionId: 'a', input: a }, { versionId: 'b', input: b });
  assert.equal(diff.knownDeltaCents, 31000);
  assert.equal(diff.knownAttributionComplete, true);
  assert.equal(diff.scope, 'known-positions-only');
  assert.equal(diff.totalDeltaCents, null);
  assert.equal(diff.fullyAttributed, false);
  assert.equal(diff.shareChangeCents, null);
  assert.equal(diff.valuationChangeCents, null);
  a.complete = true;
  b.complete = true;
  a.accounts[0].complete = false;
  const partialAccount = portfolioDiff({ versionId: 'a', input: a }, { versionId: 'b', input: b });
  assert.equal(partialAccount.totalDeltaCents, null);
  assert.equal(partialAccount.fullyAttributed, false);
});
test('extreme acknowledged valuation residual cannot overflow aggregate cents silently', () => {
  const input = (units) => ({
    schemaVersion: 'portfolio-import@1',
    asOf: '2030-01-01',
    currency: 'CNY',
    complete: true,
    accounts: [
      {
        accountId: 'synthetic',
        complete: true,
        declaredTotalCents: 300,
        positions: ['000001', '000002', '000003'].map((fundCode) => ({
          fundCode,
          bucket: 'equity',
          units,
          nav: '1000',
          navDate: '2030-01-01',
          valueCents: 100
        }))
      }
    ]
  });
  const a = inspectPortfolioInput(input('0')).input,
    b = inspectPortfolioInput(input('90000000000.00001')).input;
  assert.throws(
    () => portfolioDiff({ versionId: 'a', input: a }, { versionId: 'b', input: b }),
    /PORTFOLIO_AMOUNT_OVERFLOW/
  );
});

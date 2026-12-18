import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { cashfloor } from '../src/finance/cashfloor.mts';

const root = new URL('../', import.meta.url);
const path = 'fixtures/wealth-life/cashfloor-opening-funding.v1.json';
const fixture = () => JSON.parse(readFileSync(new URL(path, root), 'utf8'));
const cli = (args, input) =>
  spawnSync(
    process.execPath,
    ['--no-experimental-sqlite', 'src/finance/cashfloor-cli.mts', ...args],
    {
      cwd: root,
      encoding: 'utf8',
      input,
      env: { TZ: 'Pacific/Kiritimati' }
    }
  );

test('offline CLI separates the 60k available and 240k locked and keeps source/basis', () => {
  const r = cli(['--input', path, '--json']);
  assert.equal(r.status, 0, r.stderr);
  const result = JSON.parse(r.stdout);
  assert.equal(result.openingLiquidCash, '60000.00');
  assert.equal(result.monthlyAdditional, '1500.00');
  assert.equal(result.bindingMonth, 4);
  assert.equal(result.months[3].afterAdditional, '50000.00');
  assert.deepEqual(result.openingFunding, {
    asOf: '2026-12-31',
    firstCashflowMonth: '2027-01',
    lastCashflowMonth: '2027-12',
    listedAssetsTotal: '300000.00',
    countedLiquidCash: '60000.00',
    excludedRestricted: '240000.00',
    assets: fixture().openingCashSnapshot.assets.map((a) => ({
      ...a,
      countedAtOpening: a.kind === 'liquid-cash'
    }))
  });
  const text = cli(['--input', path]).stdout;
  assert.match(text, /列示资金共 300000\.00 元，计入期初现金 60000\.00 元，受限未计 240000\.00 元/);
  assert.match(text, /不计入，最早可用：2028-02-01/);
  assert.match(text, /每月最多可再存 1500\.00 元/);
});

test('same cash flows have identical old output when the old input format is used', () => {
  const legacy = JSON.parse(readFileSync(new URL('fixtures/cashfloor.json', root), 'utf8'));
  const { openingFunding, ...projection } = cashfloor(fixture());
  assert.ok(openingFunding);
  assert.deepEqual(projection, cashfloor(legacy));
  assert.equal(Object.hasOwn(cashfloor(legacy), 'openingFunding'), false);
  legacy.openingLiquidCash = '300000';
  assert.equal(cashfloor(legacy).monthlyAdditional, '23166.66', 'the known overstatement');
});

test('maturity within the projection and unknown dates do not silently credit cash', () => {
  for (const availableFrom of ['2027-04-30', null]) {
    const input = fixture();
    input.openingCashSnapshot.assets[1].availableFrom = availableFrom;
    const result = cashfloor(input);
    assert.equal(result.monthlyAdditional, '1500.00');
    assert.equal(result.openingFunding.assets[1].availableFrom, availableFrom);
    assert.equal(result.months[3].beforeAdditional, '56000.00');
    assert.equal(result.months[11].beforeAdditional, '88000.00');
  }
});

test('a month-end snapshot handles a valid leap day and exact cents without outer timezone', () => {
  const input = fixture();
  input.openingCashSnapshot.asOf = '2028-02-29';
  input.openingCashSnapshot.assets[0].amount = '60000.01';
  input.openingCashSnapshot.assets[1].availableFrom = '2029-03-01';
  const r = cli(['--input', '-', '--json'], JSON.stringify(input));
  assert.equal(r.status, 0, r.stderr);
  const result = JSON.parse(r.stdout);
  assert.equal(result.openingFunding.firstCashflowMonth, '2028-03');
  assert.equal(result.openingFunding.lastCashflowMonth, '2029-02');
  assert.equal(result.openingFunding.listedAssetsTotal, '300000.01');
});

test('a restricted-only opening is zero cash even when listed assets cover the floor', () => {
  const input = fixture();
  input.openingCashSnapshot.assets.shift();
  const result = cashfloor(input);
  assert.equal(result.openingLiquidCash, '0.00');
  assert.equal(result.openingShortfall, '50000.00');
  assert.equal(result.monthlyAdditional, '0.00');
  assert.equal(result.bindingMonth, 0);
});

test('refuse competing totals, ambiguous funding and invalid calendar dates instead of guessing', () => {
  for (const mutate of [
    (x) => (x.openingLiquidCash = '60000'),
    (x) => (x.openingCashSnapshot.assets[1].id = 'checking'),
    (x) => (x.openingCashSnapshot.assets[1].kind = 'cash-or-redeemable'),
    (x) => (x.openingCashSnapshot.assets[1].amount = '240000.001'),
    (x) => delete x.openingCashSnapshot.assets[1].availableFrom,
    (x) => delete x.openingCashSnapshot.assets[0].source,
    (x) => (x.openingCashSnapshot.assets[0].source.reference = ' '),
    (x) => (x.openingCashSnapshot.assets[0].availableFrom = '2027-03-01'),
    (x) => (x.openingCashSnapshot.assets[1].availableFrom = '2026-12-31'),
    (x) => (x.openingCashSnapshot.asOf = '2026-12-30'),
    (x) => (x.openingCashSnapshot.asOf = '2026-02-29'),
    (x) => (x.openingCashSnapshot.assets = [])
  ]) {
    const input = fixture();
    mutate(input);
    const r = cli(['--input', '-', '--json'], JSON.stringify(input));
    assert.equal(r.status, 1, JSON.stringify(input));
    assert.equal(r.stdout, '');
    assert.ok(r.stderr.length > 0);
  }
});

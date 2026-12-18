import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { cashfloor } from '../src/finance/cashfloor.mts';
const fixture = () =>
  JSON.parse(readFileSync(new URL('../fixtures/cashfloor.json', import.meta.url), 'utf8'));
const root = new URL('../', import.meta.url);
function cli(args = [], input) {
  return spawnSync(process.execPath, ['src/finance/cashfloor-cli.mts', ...args], {
    cwd: root,
    encoding: 'utf8',
    input
  });
}
function fromCli(input) {
  const result = cli(['--input', '-', '--json'], JSON.stringify(input));
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}
test('human command explains the tightest month in the supplied synthetic example', () => {
  const r = cli();
  assert.equal(r.status, 0);
  assert.match(r.stdout, /合成示例/);
  assert.match(r.stdout, /1500.00 元/);
  assert.match(r.stdout, /第 4 个月/);
});
for (const [amount, month, maximum, shortfall, end] of [
  ['-20000.00', 4, '1500.00', '0.00', '50000.00'],
  ['-30000.00', 4, '0.00', '4000.00', '46000.00'],
  ['-20000.00', 2, '0.00', '2000.00', '48000.00']
])
  test('CLI: ' + amount + ' in month ' + month, () => {
    const s = fixture();
    Object.assign(s.events[1], { amount, month });
    const r = fromCli(s);
    assert.equal(r.months.length, 12);
    assert.equal(r.monthlyAdditional, maximum);
    assert.equal(r.bindingMonth, month);
    assert.equal(r.months[month - 1].baselineShortfall, shortfall);
    assert.equal(r.months[month - 1].afterAdditional, end);
    assert.ok(r.months[month - 1].events.some((e) => e.id === 'planned-expense'));
  });
test('one-off confirmed income only enters after arrival; unconfirmed bonus never enters', () => {
  const s = fixture();
  s.events = [
    { id: 'bonus', month: 2, amount: '10000', status: 'unconfirmed' },
    { id: 'refund', month: 11, amount: '4000', status: 'confirmed' }
  ];
  const r = cashfloor(s);
  assert.deepEqual(r.ignoredUnconfirmedIncome, ['bonus']);
  assert.equal(r.months[9].beforeAdditional, '60000.00');
  assert.equal(r.months[10].beforeAdditional, '64000.00');
  assert.equal(r.months[11].beforeAdditional, '64000.00');
});
test('existing monthly transfer and one annual premium are deducted before deriving headroom', () => {
  const s = fixture();
  s.events = [
    { id: 'scheduled-saving', month: 'monthly', amount: '-200', status: 'confirmed' },
    { id: 'annual-premium', month: 4, amount: '-1000', status: 'assumed' }
  ];
  const r = cashfloor(s);
  assert.equal(r.months[11].beforeAdditional, '56600.00');
  assert.equal(r.monthlyAdditional, '550.00');
});
test('opening shortfall is explicit even if regular income covers it later', () => {
  const s = fixture();
  s.openingLiquidCash = '49999.99';
  s.events = s.events.slice(0, 1);
  const r = cashfloor(s);
  assert.equal(r.bindingMonth, 0);
  assert.equal(r.openingShortfall, '0.01');
  assert.equal(r.monthlyAdditional, '0.00');
});
test('round the bound down to cents and never turn missing data into zero', () => {
  const s = fixture();
  s.openingLiquidCash = '50001.00';
  s.events = [];
  const r = cashfloor(s);
  assert.equal(r.monthlyAdditional, '0.08');
  assert.equal(r.bindingMonth, 12);
  assert.equal(r.months[11].afterAdditional, '50000.04');
  delete s.openingLiquidCash;
  assert.throws(() => cashfloor(s), /openingLiquidCash/);
});
test('zero headroom is not a deficit and ties choose the first equally tight month', () => {
  const s = fixture();
  s.openingLiquidCash = s.floor;
  s.events = [];
  const r = cashfloor(s);
  assert.equal(r.bindingMonth, 1);
  assert.equal(r.monthlyAdditional, '0.00');
  assert.ok(r.months.every((m) => m.baselineShortfall === '0.00'));
});
test('currency, precision, undecided expense, event reuse and unknown timing are rejected', () => {
  for (const mutate of [
    (s) => (s.currency = 'USD'),
    (s) => (s.events[0].amount = '25.123'),
    (s) => (s.events[1].status = 'unconfirmed'),
    (s) => (s.events[1].id = s.events[0].id),
    (s) => (s.events[1].month = 13),
    (s) => (s.nonLiquidAssets = '240000')
  ]) {
    const s = fixture();
    mutate(s);
    assert.throws(() => cashfloor(s));
  }
});
test('CLI invalid input exits nonzero without a result', () => {
  const r = cli(['--input', '-', '--json'], '{"floor":"0"}');
  assert.notEqual(r.status, 0);
  assert.equal(r.stdout, '');
});

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { projectCashEvents } from '../src/finance/planning/cash-events.mts';

const cli = 'src/finance/planning/cash-events-cli.mts';
const fixturePath = 'fixtures/wealth-life/cash-events.v1.json';
const fixture = () => JSON.parse(readFileSync(fixturePath, 'utf8'));
const command = (name, options = {}) =>
  spawnSync(process.execPath, [cli, '--input', name], { encoding: 'utf8', env: {}, ...options });

test('real offline CLI adds the three months without counting the internal transfer', () => {
  const result = command(fixturePath);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.unit, 'cents');
  assert.deepEqual(report.totals, {
    inflowCents: '1200000',
    outflowCents: '100001',
    netCents: '1099999'
  });
  assert.equal(report.confirmed.netCents, '1200000');
  assert.equal(report.assumed.netCents, '-100001');
  assert.deepEqual(report.transfers.complete, [
    {
      date: '2028-02-29',
      transferId: 'move-1',
      from: 'checking',
      to: 'retirement',
      amountCents: '300000',
      basis: 'confirmed'
    }
  ]);
  assert.deepEqual(report.transfers.incomplete, []);
});

test('leap day and monthly anchors stay stable across time zones', () => {
  const a = command(fixturePath, { env: { TZ: 'America/New_York' } });
  const b = command(fixturePath, { env: { TZ: 'Pacific/Kiritimati' } });
  assert.equal(a.status, 0, a.stderr);
  assert.equal(b.status, 0, b.stderr);
  assert.equal(a.stdout, b.stdout);
  const report = JSON.parse(a.stdout);
  const months = report.events.filter((row) => row.id === 'member-a-income');
  assert.deepEqual(
    months.map((row) => row.date),
    ['2028-01-31', '2028-02-29', '2028-03-31']
  );
  assert.equal(months[1].source.ref, 'fixture:monthly-income');
  assert.equal(months[1].actor, 'member-a');
  assert.equal(report.events.filter((row) => row.date === '2028-02-29').length, 4);
  const invalid = fixture();
  invalid.events[1].start = '2027-02-29';
  assert.throws(() => projectCashEvents(invalid), /CASH_EVENT_DATE/);
});

test('a short reporting window does not shift previously anchored bills', () => {
  const input = fixture();
  input.from = '2028-02-15';
  input.through = '2028-03-30';
  const reported = projectCashEvents(input);
  assert.equal(reported.confirmed.netCents, '400000');
  assert.equal(
    reported.events.filter((row) => row.id === 'member-a-income').at(0).date,
    '2028-02-29'
  );
});

test('same event replay is idempotent, reordered input stable, conflicting IDs fail', () => {
  const input = fixture();
  const expected = projectCashEvents(input);
  input.events.push({ ...input.events[0], amount: '4000' }, input.events[2]);
  input.events.reverse();
  assert.deepEqual(projectCashEvents(input), expected);
  input.events.push({ ...input.events.at(-1), amount: '3999.99' });
  assert.throws(() => projectCashEvents(input), /CASH_EVENT_DUPLICATE_CONFLICT/);
});

test('zero is not missing, precision is exact, and unsupported currency never converts', () => {
  const input = fixture();
  input.events = [input.events[1]];
  input.events[0].amount = '0';
  assert.equal(projectCashEvents(input).events[0].amountCents, '0');
  delete input.events[0].amount;
  assert.throws(() => projectCashEvents(input), /CASH_EVENT_AMOUNT/);
  input.events[0].amount = '1.001';
  assert.throws(() => projectCashEvents(input), /CASH_EVENT_AMOUNT/);
  input.events[0].amount = '1.01';
  input.events[0].currency = 'USD';
  assert.throws(() => projectCashEvents(input), /CASH_EVENT_UNSUPPORTED_CURRENCY/);
});

test('one-sided transfer remains unresolved and never increases external inflow or outflow', () => {
  const input = fixture();
  input.events = [input.events[2], input.events[2]];
  const report = projectCashEvents(input);
  assert.deepEqual(report.totals, { inflowCents: '0', outflowCents: '0', netCents: '0' });
  assert.deepEqual(report.transfers.complete, []);
  assert.deepEqual(report.transfers.incomplete, [
    { date: '2028-02-29', transferId: 'move-1', eventId: 'monthly-transfer-debit' }
  ]);
});

test('imbalanced or same-account transfer fails instead of silently settling', () => {
  for (const partial of [{ amount: '2999.99' }, { account: 'checking' }, { basis: 'assumed' }]) {
    const input = fixture();
    input.events[3] = { ...input.events[3], ...partial };
    assert.throws(() => projectCashEvents(input), /CASH_TRANSFER_CONFLICT/);
  }
});

test('stdin behaves like file input, and invalid CLI inputs emit no report', () => {
  const good = command('-', { input: JSON.stringify(fixture()) });
  assert.equal(good.status, 0, good.stderr);
  assert.deepEqual(JSON.parse(good.stdout), projectCashEvents(fixture()));
  const input = fixture();
  input.events[0].direction = 'automatic';
  const bad = command('-', { input: JSON.stringify(input) });
  assert.equal(bad.status, 1, bad.stderr);
  assert.equal(bad.stderr.trim(), 'CASH_EVENT_DIRECTION');
  assert.equal(bad.stdout, '');
});

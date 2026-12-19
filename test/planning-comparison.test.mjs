import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import * as examples from '../fixtures/planning-comparison/examples.mjs';
import { budget, sensitivity } from '../src/finance/planning/budget.mts';
import { compareHousing, compareCareer } from '../src/finance/planning/paths.mts';
import { liquidity } from '../src/finance/planning/liquidity.mts';
import { checkGoals } from '../src/finance/planning/goals.mts';
const { event } = examples;
test('cash baseline and single-factor changes settle at month end with explicit provenance', () => {
  const input = examples.cash(),
    { original, alternatives } = sensitivity(input);
  assert.equal(original.result.openingLiquidCash, '60000.00');
  assert.equal(original.result.months[3].afterAdditional, '50000.00');
  assert.equal(original.retirementGapCents, 50000);
  assert.equal(original.desiredGapCents, 100000);
  assert.deepEqual(original.ignored, ['pending']);
  assert.equal(original.beyondHorizon, 'unverified');
  assert.deepEqual(
    [original, ...alternatives.map((a) => a.after)].map((x) => [
      x.result.bindingMonth,
      x.result.monthlyAdditional,
      x.months[x.result.bindingMonth - 1].shortfallCents
    ]),
    [
      [4, '1500.00', 0],
      [4, '0.00', 400000],
      [2, '0.00', 200000]
    ]
  );
  assert.deepEqual(input, examples.cash());
  assert.deepEqual(original.months[3].events, ['annual', 'existing', 'salary']);
  assert.equal(alternatives[0].replacement.status, 'assumed');
  assert.equal(alternatives[0].before.source.kind, 'synthetic');
});
test('unavailable funds, an opening deficit, a one-off inflow, duplicate premiums and a different horizon', () => {
  const { baseline: b } = examples.cash();
  b.retirement.start = '2027-01-31';
  b.events.push(event('paid', 'income', 1000, 5, 5));
  const v = budget(b);
  assert.equal(v.retirementGapCents, null);
  assert.equal(v.months[3].balanceCents, 5600000);
  assert.equal(v.months[4].balanceCents, 6100000);
  assert.equal(v.months[5].balanceCents, 6500000);
  b.assets[0].cents = 4900000;
  assert.equal(budget(b).result.openingShortfall, '1000.00');
  assert.equal(budget(b).result.monthlyAdditional, '0.00');
  b.events.push(event('annual', 'premium', 500));
  assert.throws(() => budget(b));
});
test('housing budgets ignore labels, keep maintenance and charge relocation and temporary housing once', () => {
  const raw = examples.housing();
  const [a, b] = compareHousing(raw);
  assert.deepEqual(
    [a.annualDrawCents, b.annualDrawCents, a.firstYearRatio, b.firstYearRatio],
    [10800000, 6000000, 0.036, 0.02]
  );
  const city = raw.options[1];
  city.home = '甲';
  city.work = '丙';
  city.retirement = '乙';
  assert.deepEqual(compareHousing(raw)[1].projection, b.projection);
  city.budget.events.push(
    event('move', 'move', 20000, 4, 4),
    event('loan', 'mortgage', 1500, 1, 2),
    event('fee', 'maintenance', 500),
    event('second', 'second-home', 1000, 1, 2),
    event('rail', 'commute', 300, 1, 2)
  );
  const changed = compareHousing(raw)[1];
  assert.equal(changed.annualDrawCents, 9160000);
  assert.deepEqual(changed.projection.months[2].events, ['fee', 'income', 'living']);
  assert.equal(changed.projection.months.filter((m) => m.events.includes('move')).length, 1);
  assert.deepEqual(compareHousing(examples.housing())[1], b);
  city.householdChanges = [{ month: 3, people: 3 }];
  assert.equal(compareHousing(raw)[1].schedule[2].people, 3);
  delete city.budget.events[2].includedIn;
  assert.throws(() => compareHousing(raw));
});
test('career comparison separates preferences and evidence from money and does not annualize one-off income', () => {
  const raw = examples.career();
  const { paths } = compareCareer(raw);
  const [change] = paths;
  assert.equal(change.differences[1].cumulativeCents, -4000000);
  assert.equal(change.projection.months[1].balanceCents, 2600000);
  assert.equal(change.projection.months[1].shortfallCents, 400000);
  assert.deepEqual(
    paths.map((p) => p.recoveryMonth),
    [12, null, null]
  );
  assert.deepEqual(change.constraints, {
    familyShortHours: 2,
    weeklyExcessHours: 1,
    relocationConflict: true
  });
  assert.equal(change.confirmedSchedule, null);
  raw.paths[0].confirmSchedule = true;
  raw.minimumFamilyHours = 8;
  const other = compareCareer(raw).paths[0];
  assert.equal(other.constraints.familyShortHours, 0);
  assert.equal(other.confirmedSchedule.length, 12);
  assert.deepEqual(other.differences, change.differences);
  raw.paths[0].budget.events.push(
    event('one', 'side-income', 1000, 5, 5),
    event('cost', 'side-cost', 100, 5, 5)
  );
  assert.equal(compareCareer(raw).paths[0].differences[11].cumulativeCents, 90000);
  raw.paths[0].budget.events[2].end = 6;
  assert.equal(compareCareer(raw).paths[0].recoveryMonth, null);
});
test('manual funding excludes reserves and groups equal priorities without deciding a dispute', () => {
  const raw = examples.goals();
  const { baseline, alternatives, excluded, disputed } = checkGoals(raw);
  assert.deepEqual(baseline.firstGap.goals, ['care']);
  assert.equal(baseline.firstGap.shortfallCents, 3000000);
  assert.equal(excluded.length, 2);
  assert.equal(disputed[0].scope, 'personal');
  assert.equal(alternatives[0].projection.firstGap.due, '2026-01-01');
  assert.equal(raw.commitments[1].due, '2026-02-01');
  raw.commitments[1].priority = 1;
  assert.deepEqual(checkGoals(raw).alternatives[0].projection.firstGap.goals, [
    'education',
    'care'
  ]);
  raw.commitments[2].inBudget = false;
  assert.equal(checkGoals(raw).baseline.rows.at(-1).shortfallCents, 3200000);
  assert.throws(() => checkGoals({ ...raw, otherMember: 'private' }));
});
test('liquidity distinguishes NAV and availability, holiday rolls, non-overlapping buckets, reversed FX and actual flows', () => {
  const raw = examples.liquidity();
  const v = liquidity(raw);
  assert.deepEqual(
    v.windows.map((w) => w.ids),
    [['usd'], ['pending'], ['bill']]
  );
  assert.equal(v.rows[2].effectiveAvailability, '2026-01-13');
  assert.equal(v.netCents, 80000);
  assert.equal(v.windows[2].cumulativeNetCents, 70000);
  assert.deepEqual(v.rows[0].attribution, {
    changeCents: 18000,
    valuationCents: 6500,
    fxCents: 5000,
    actualFlowCents: 6800,
    residualCents: -300
  });
  const item = raw.positions[0];
  item.previous.flowLocalCents = null;
  assert.equal(liquidity(raw).rows[0].attribution.valuationCents, null);
  Object.assign(item.quote, { base: 'CNY', terms: 'USD', micros: 125000 });
  assert.equal(liquidity(raw).rows[0].convertedCents, 80000);
  for (const q of [{ ...item.quote, expires: '2026-01-01' }, null]) {
    item.quote = q;
    const missing = liquidity(raw);
    assert.deepEqual(missing.unconverted, ['usd']);
    assert.equal(missing.netCents, null);
    assert.equal(missing.windows[2].cumulativeNetCents, null);
  }
  raw.positions.push(item);
  assert.throws(() => liquidity(raw));
});
test('cold CLI replay checks original assumptions and every calculated field', () => {
  const run = (action, input) =>
    spawnSync(process.execPath, ['src/finance/planning/compare-cli.mts', action, '-'], {
      input: JSON.stringify(input),
      encoding: 'utf8'
    });
  for (const kind of ['cash', 'housing', 'career', 'goals', 'liquidity']) {
    const receipt = run(kind, examples[kind]());
    assert.equal(receipt.status, 0, receipt.stderr);
    const record = JSON.parse(receipt.stdout);
    assert.equal(run('verify', record).status, 0);
    assert.equal(run('verify', { ...record, input: {} }).status, 1);
    assert.equal(run('verify', { ...record, result: {} }).status, 1);
  }
});

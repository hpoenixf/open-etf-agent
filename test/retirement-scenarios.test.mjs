import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  retirementScenario,
  compareStopAges
} from '../src/finance/planning/retirement-scenarios.mts';
import { regionalRetirement, selectBenefit } from '../src/finance/planning/retirement-region.mts';

const load = (name) => JSON.parse(readFileSync('fixtures/wealth-life/' + name + '.json', 'utf8'));
const sample = load('stop-ages');
const region = load('region');
const baseline = {
  ...region.plan,
  pension: { kind: 'specified', fromAge: 65, monthlyCents: 300000 }
};
const run = (change = {}, path = {}) =>
  retirementScenario({ plan: { ...baseline, ...change }, path: { stopAge: 60, ...path } });
test('exact retirement bridge, before/after checks and budget capacity', () => {
  const base = run({ monthlyBudgetCents: 420000 });
  assert.equal(base.requiredPrincipalCents, '78000000');
  assert.equal(base.projectedPrincipalCents, '54000000');
  assert.equal(base.minimumMonthlySavingCents, '500000');
  assert.equal(base.budgetMarginCents, '-80000');
  assert.equal(run({ monthlySavingCents: 499999 }).gapCents, '120');
  assert.equal(run({ monthlySavingCents: 500000 }).gapCents, '0');
  assert.equal(run({}, { pauseMonths: 12 }).minimumMonthlySavingCents, '555556');
  assert.equal(run({ currentAge: 63 }).minimumMonthlySavingCents, null);
  assert.equal(
    run({ pension: { ...baseline.pension, fromAge: 75 } }).requiredPrincipalCents,
    '96000000'
  );
  assert.throws(() => run({ pension: undefined }));
  assert.throws(() => run({ totalAssetsCents: 5000 }));
});
test('first shortage, return stress, fixed expenses and longevity are separate changes', () => {
  const base = run();
  const negatives = run({ annualNetReturnBps: -200 });
  assert.ok(+negatives.gapCents > +base.gapCents);
  assert.ok(+run({ annualInflationBps: 200 }).gapCents > +base.gapCents);
  assert.ok(+run({ planThroughAge: 75 }).gapCents > +base.gapCents);
  assert.equal(run({}, { stopAge: 55 }).gapCents, '90000000');
  assert.equal(run({}, { stopAge: 65 }).gapCents, '0');
  for (const months of [1, 12]) {
    const late = run({
      nominalExpenses: [{ fromAge: 68, monthOfAge: 2, months, monthlyCents: 100000 }]
    });
    assert.equal(+late.gapCents, +base.gapCents + months * 100000);
  }
  const household = {
    principalCents: 300000000,
    currentAge: 60,
    planThroughAge: 90,
    pension: { kind: 'excluded' },
    monthlySpendingCents: 500000
  };
  assert.equal(run(household).endingCents, '120000000');
  assert.equal(run({ ...household, monthlySpendingCents: 1000000 }).firstShortfallMonth, 301);
  const partner = run({
    partner: {
      id: 'b',
      pay: { untilAge: 62, monthlyCents: 200000 },
      pension: { kind: 'specified', fromAge: 63, monthlyCents: 100000 }
    }
  });
  assert.equal(partner.periods[23].partnerPayCents, '200000');
  assert.equal(partner.periods[24].partnerPayCents, '0');
  assert.equal(partner.periods[36].partnerPensionCents, '100000');
  assert.equal(partner.periods[60].spendingCents, '800000');
  assert.equal(partner.periods[60].requiredFromAssetsCents, '400000');
});
test('reverse target and contribution replay with annual cent rounding and a protected floor', () => {
  for (const annualNetReturnBps of [-200, 1, 450]) {
    const plan = { annualNetReturnBps, floorCents: 3000000, annualInflationBps: 177 };
    const target = run(plan);
    const amount = Number(target.minimumMonthlySavingCents);
    const exactly = run({ ...plan, monthlySavingCents: amount });
    assert.equal(exactly.firstShortfallMonth, null);
    assert.ok(+exactly.endingCents >= plan.floorCents);
    assert.notEqual(run({ ...plan, monthlySavingCents: amount - 1 }).firstShortfallMonth, null);
    const atStop = {
      ...plan,
      currentAge: 60,
      principalCents: +target.requiredPrincipalCents,
      annualInflationBps: 0
    };
    const needed = Number(run(atStop).requiredPrincipalCents);
    assert.equal(run({ ...atStop, principalCents: needed }).firstShortfallMonth, null);
    assert.notEqual(run({ ...atStop, principalCents: needed - 1 }).firstShortfallMonth, null);
  }
});
test('withdrawal timing exposes sequence risk, absent without withdrawals', () => {
  const check = (rates, withdraw) =>
    run({
      currentAge: 60,
      planThroughAge: 62,
      principalCents: 100000000,
      monthlySpendingCents: 0,
      returnsByAge: rates.map((bps, k) => ({ age: 60 + k, bps })),
      nominalExpenses: withdraw
        ? [60, 61].map((fromAge) => ({ fromAge, monthOfAge: 1, months: 1, monthlyCents: 10000000 }))
        : []
    });
  for (const [rates, expected] of [
    [[-2000, 2500], '77500000'],
    [[2500, -2000], '82000000']
  ]) {
    assert.equal(check(rates, true).endingCents, expected);
    assert.equal(check(rates, false).endingCents, '100000000');
  }
});
test('stopping, part-time and a temporary break use the same horizon', () => {
  const a = compareStopAges(sample);
  assert.equal(a.full.earliestAge, 50);
  assert.equal(a.partTime.earliestAge, 48);
  assert.equal(a.yearsEarlier, 2);
  assert.equal(a.full.previousFailure.projectedPrincipalCents, '168000000');
  assert.equal(a.full.previousFailure.gapCents, '18000000');
  assert.equal(a.full.previousFailure.firstShortfallMonth, 337);
  assert.equal(a.full.candidates[10].endingCents, '0');
  assert.equal(a.partTime.candidates[8].endingCents, '0');
  assert.ok(a.basic.earliestAge < a.ideal.earliestAge);
  assert.equal(a.breakPlan.status, 'temporary-break');
  assert.equal(
    compareStopAges({ ...sample, resume: { untilAge: 65 } }).breakPlan.status,
    'coverage-only'
  );
  const other = (plan) => compareStopAges({ ...sample, plan: { ...sample.plan, ...plan } }).full;
  assert.ok(other({ principalCents: 50000000 }).earliestAge > 50);
  assert.ok(other({ annualNetReturnBps: -200 }).earliestAge > 50);
  assert.equal(other({ monthlySpendingCents: 5000000 }).earliestAge, null);
  assert.equal(
    other({ totalAssetsCents: 300000000, principalCents: 300000000 }).atLowerBound,
    true
  );
  const move = { when: 'stop', movingCostCents: 1000000, monthlySpendingCents: 300000 };
  assert.ok(other({ move }).earliestAge < other({ move: { ...move, when: 60 } }).earliestAge);
});
test('two reviewed synthetic cohorts, no caller-controlled rules or ambiguous authority', () => {
  const old = regionalRetirement(region);
  const next = { ...region, effectiveOn: '2027-01-01' };
  assert.equal(old.result.gapCents, '24000000');
  assert.equal(regionalRetirement(next).result.gapCents, '22800000');
  assert.deepEqual(regionalRetirement(region), old);
  assert.notEqual(old.ruleSha256, regionalRetirement(next).ruleSha256);
  for (const change of [
    { region: 'other' },
    { effectiveOn: '2028-01-01' },
    { asOf: '2027-03-01' },
    { plan: baseline },
    { rule: old.rule }
  ]) {
    assert.throws(() => regionalRetirement({ ...region, ...change }));
  }
  for (const asOf of ['2026-11-30', '2026-12-18'])
    assert.throws(() => regionalRetirement({ ...next, asOf }));
  for (const invalid of [[old.rule, old.rule], [{ ...old.rule, source: '' }]]) {
    assert.throws(() => selectBenefit(invalid, region.region, region.effectiveOn, region.asOf));
  }
});
test('CLI pins the selected regional rule and rejects a changed receipt after restart', () => {
  const cli = (args, data) =>
    spawnSync(process.execPath, ['src/finance/planning/retirement-scenarios-cli.mts', ...args], {
      input: JSON.stringify(data),
      encoding: 'utf8',
      env: {}
    });
  const receipt = JSON.parse(cli(['region', '-'], region).stdout);
  const verify = ['verify', '-', receipt.sha256];
  assert.equal(cli(verify, receipt).status, 0);
  receipt.result.rule.monthlyCents = 1;
  assert.equal(cli(verify, receipt).status, 1);
  const bad = cli(['region', '-'], { ...region, region: 'private-input' });
  assert.equal(bad.status, 1);
  assert.equal(bad.stdout, '');
  assert.doesNotMatch(bad.stderr, /private-input/);
});

test('the reported window excludes impossible breaks and preserves the dated move', () => {
  const search = {
    ...sample,
    lastAge: 70,
    plan: {
      ...sample.plan,
      move: { when: 62, movingCostCents: 500000, monthlySpendingCents: 400000 }
    }
  };
  const result = compareStopAges(search);
  assert.equal(result.full.lastTestedAge, 62);
  assert.equal(result.partTime.lastTestedAge, 59);
  assert.equal(result.breakPlan.lastTestedAge, 59);
  assert.equal(result.full.candidates.at(-1).stopAge, 62);
  assert.equal(retirementScenario(load('retirement-stress')).endingCents, '77500000');
});

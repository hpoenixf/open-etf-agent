import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { projectRetirementGap } from '../src/finance/planning/retirement-gap.mts';

const reference = JSON.parse(readFileSync('fixtures/wealth-life/reference-cases.v1.json', 'utf8'));
const wanted = reference.households.find((h) => h.id === 'pension-bridge').expected;
const toCents = (yuan) => String(yuan * 100);
const cli = 'src/finance/planning/retirement-gap-cli.mts';
const run = (argv, input) =>
  spawnSync(process.execPath, ['--no-experimental-sqlite', cli, ...argv], {
    input,
    encoding: 'utf8',
    env: {}
  });
const call = (...args) => {
  const result = run(args);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
};
const manual = (overrides = {}) => ({
  schemaVersion: 'retirement-gap@1',
  currency: 'CNY',
  annualNetReturnBps: 0,
  annualInflationBps: 0,
  currentAge: 50,
  stopWorkAge: 60,
  planThroughAge: 70,
  availableRetirementPrincipal: '180000.00',
  monthlySaving: '3000.00',
  monthlySpending: '8000.00',
  pension: { kind: 'specified', startsAtAge: 65, monthlyAmount: '3000.00' },
  ...overrides
});

test('real keyless CLI matches the checked-in 50万 pension bridge through 70, exclusive', () => {
  const r = call('--example');
  assert.equal(r.mode, 'synthetic');
  assert.equal(r.availableRetirementPrincipalCents, toCents(wanted.availableRetirementPrincipal));
  assert.deepEqual(r.pensionBridge, {
    months: wanted.bridgeMonths,
    spendingCents: toCents(wanted.bridgeSpend)
  });
  assert.equal(r.requiredPrincipalCents, '78000000');
  assert.equal(r.requiredPrincipalCents, toCents(wanted.retirementTarget));
  assert.equal(r.projectedPrincipalCents, toCents(wanted.baselineRetirementAssets));
  assert.equal(r.gapCents, toCents(wanted.baselineRetirementGap));
  assert.equal(r.minimumMonthlySavingCents, '500000');
  assert.equal(r.additionalMonthlySavingCents, '200000');
  assert.equal(r.periods[59].pensionCents, '0');
  assert.equal(r.periods[60].ageYears, 65);
  assert.equal(r.periods[60].pensionCents, '300000');
  assert.equal(r.periods[119].ageYears, 69);
  assert.equal(r.periods[119].monthIntoAge, 12);
  assert.equal(r.periods.length, 120);
  assert.equal(r.firstUnfundedMonth, 73);
  assert.equal(r.periods[71].unfundedCents, '0');
  assert.equal(r.periods[72].unfundedCents, '500000');
});

test('minimum monthly contribution is exact: one cent lower leaves 1.20 yuan uncovered', () => {
  const minimum = projectRetirementGap(manual({ monthlySaving: '5000.00' }));
  assert.equal(minimum.gapCents, '0');
  assert.equal(minimum.firstUnfundedMonth, null);
  assert.equal(minimum.totalUnfundedCents, '0');
  assert.equal(minimum.endingBalanceCents, '0');
  const below = projectRetirementGap(manual({ monthlySaving: '4999.99' }));
  assert.equal(below.gapCents, '120');
  assert.equal(below.firstUnfundedMonth, 120);
  assert.equal(below.periods.at(-1).unfundedCents, '120');
});

test('pause removes exactly 12 contributions and rounds the minimum upward only once', () => {
  const baseline = call('--example');
  const r = call('--example', '--pause-first-year');
  assert.equal(r.projectedPrincipalCents, toCents(wanted.pausedRetirementAssets));
  assert.equal(r.gapCents, toCents(wanted.pausedRetirementGap));
  assert.equal(Number(r.gapCents) - Number(baseline.gapCents), Number(toCents(wanted.gapIncrease)));
  assert.deepEqual(r.pausedMonths, wanted.removedSavingMonths);
  assert.equal(r.paidSavingMonths, 108);
  assert.equal(r.minimumMonthlySavingCents, '555556');
  assert.deepEqual(call('--example'), baseline);
  const options = {
    savingPause: { firstMonth: 1, lastMonth: 12, livingCostsFundedSeparately: true }
  };
  assert.equal(
    projectRetirementGap(manual({ ...options, monthlySaving: '5555.56' })).gapCents,
    '0'
  );
  assert.equal(
    projectRetirementGap(manual({ ...options, monthlySaving: '5555.55' })).gapCents,
    '60'
  );
});

test('explicitly excluding a pension differs from leaving its treatment unspecified', () => {
  const excluded = projectRetirementGap(manual({ pension: { kind: 'excluded' } }));
  assert.equal(excluded.requiredPrincipalCents, '96000000');
  assert.equal(excluded.pensionBridge, null);
  assert.throws(() => projectRetirementGap(manual({ pension: undefined })), /RETIREMENT_PENSION/);
  const delayed = projectRetirementGap(
    manual({
      pension: { kind: 'specified', startsAtAge: 75, monthlyAmount: '3000.00' }
    })
  );
  assert.equal(delayed.pensionBridge.months, 120);
  assert.equal(delayed.requiredPrincipalCents, excluded.requiredPrincipalCents);
});

test('already retired can see the covered period, never an invented savings installment', () => {
  const r = projectRetirementGap(
    manual({
      currentAge: 68,
      availableRetirementPrincipal: '10000.00',
      monthlySaving: '0',
      monthlySpending: '1000.00',
      pension: { kind: 'excluded' }
    })
  );
  assert.equal(r.assumptions.fromAgeInclusive, 68);
  assert.equal(r.workingMonths, 0);
  assert.equal(r.retirementMonths, 24);
  assert.equal(r.consecutiveFundedMonths, 10);
  assert.equal(r.firstUnfundedMonth, 11);
  assert.equal(r.minimumMonthlySavingCents, null);
  assert.equal(r.additionalMonthlySavingCents, null);
  assert.equal(r.totalUnfundedCents, '1400000');
});

test('later pension surplus cannot fund earlier spending on paper', () => {
  const r = projectRetirementGap(
    manual({
      currentAge: 60,
      planThroughAge: 62,
      availableRetirementPrincipal: '0',
      monthlySaving: '0',
      monthlySpending: '1000.00',
      pension: { kind: 'specified', startsAtAge: 61, monthlyAmount: '2000.00' }
    })
  );
  assert.equal(r.requiredPrincipalCents, '1200000');
  assert.equal(r.firstUnfundedMonth, 1);
  assert.equal(r.totalUnfundedCents, '1200000');
  assert.equal(r.endingBalanceCents, '1200000');
});

test('stdin with unsupported assumptions exits nonzero without showing a plausible estimate', () => {
  for (const overrides of [
    { annualNetReturnBps: -200 },
    { annualInflationBps: undefined },
    { currency: 'USD' },
    { savingPause: { firstMonth: 1, lastMonth: 12, livingCostsFundedSeparately: false } },
    { availableRetirementPrincipal: '180000.001' },
    { planThroughAge: 60 }
  ]) {
    const failure = run(['--input', '-'], JSON.stringify(manual(overrides)));
    assert.equal(failure.status, 1, failure.stderr);
    assert.match(failure.stderr, /^RETIREMENT_[A-Z_]+/);
    assert.equal(failure.stdout, '');
  }
});

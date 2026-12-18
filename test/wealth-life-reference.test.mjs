import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// This reference arithmetic verifies the fixture, not Fundlix's future planning engine.
const cases = JSON.parse(
  readFileSync(new URL('../fixtures/wealth-life/reference-cases.v1.json', import.meta.url), 'utf8')
);
const [reserve, cash, pension, fire, stress] = cases.households;
const sum = (numbers) => numbers.reduce((a, b) => a + b, 0);
const span = (months) => Array.from({ length: months }, (_, i) => i + 1);

function available(household, allocations = household.allocations) {
  const { cash, restrictedFinancialAssets } = household.assets;
  const investable = cash + restrictedFinancialAssets;
  const occupied = restrictedFinancialAssets + sum(Object.values(allocations));
  return { investable, occupied, availableRetirementPrincipal: investable - occupied };
}

test('reference contract is synthetic, versioned, and spans five asset levels inclusively', () => {
  assert.equal(cases.schemaVersion, 'fundlix-wealth-life-reference@1');
  assert.equal(cases.provenance, 'synthetic');
  assert.equal(cases.currency, 'CNY');
  assert.equal(cases.moneyUnit, 'whole-yuan');
  assert.equal(cases.assumptions.annualReturn, 0);
  assert.equal(cases.assumptions.annualInflation, 0);
  assert.equal(new Set(cases.households.map((h) => h.id)).size, 5);
  assert.deepEqual(
    cases.households.map((h) => available(h).investable),
    [100000, 300000, 500000, 1000000, 3000000]
  );
  for (const h of cases.households) {
    assert.ok(
      [...Object.values(h.assets), ...Object.values(h.allocations)].every(Number.isSafeInteger)
    );
    assert.ok([...Object.values(h.assets), ...Object.values(h.allocations)].every((n) => n >= 0));
    for (const [key, value] of Object.entries(available(h))) assert.equal(h.expected[key], value);
  }
});

test('same assets do not imply same free principal; the primary residence is not spendable', () => {
  const control = cases.sameAssetsDifferentObligations;
  assert.equal(control.compareWith, reserve.id);
  assert.ok(reserve.assets.primaryHome > 0);
  assert.equal(available(reserve).availableRetirementPrincipal, 50000);
  const alternative = available(reserve, control.alternativeAllocations);
  assert.equal(alternative.investable, 100000);
  assert.equal(
    alternative.availableRetirementPrincipal,
    control.expectedAvailableRetirementPrincipal
  );
  assert.equal(alternative.availableRetirementPrincipal, 30000);
});

test('cash scenario stays above the floor at 1,500 but one more yuan breaks month 4', () => {
  const { floor, monthlyNet, expenseMonth, expense } = cash.cashFloor;
  const opening = cash.assets.cash;
  const endsAt = (saving) =>
    span(12).map(
      (month) => opening + month * (monthlyNet - saving) - (month >= expenseMonth ? expense : 0)
    );
  assert.equal(opening, cash.expected.availableCash);
  const observed = endsAt(cash.expected.additionalSaving);
  assert.ok(observed.every((balance) => balance >= floor));
  assert.equal(
    observed[cash.expected.bindingMonth - 1],
    cash.expected.bindingMonthCashAfterAdditionalSaving
  );
  assert.equal(observed[cash.expected.bindingMonth - 1], floor);
  assert.ok(endsAt(cash.expected.additionalSaving + 1)[cash.expected.bindingMonth - 1] < floor);
});

test('pension starts later, and 24万→27.6万 comes only from months 1 through 12', () => {
  const r = pension.retirement;
  const bridge = (r.pensionAge - r.stopAge) * 12;
  const target =
    bridge * r.monthlySpending +
    (r.untilAge - r.pensionAge) * 12 * (r.monthlySpending - r.monthlyPension);
  const original = span((r.stopAge - r.ageNow) * 12).map((month) => ({
    month,
    amount: r.monthlySaving
  }));
  const copy = JSON.stringify(original);
  const paused = original.map(({ month, amount }) => ({
    month,
    amount: month >= pension.pause.firstMonth && month <= pension.pause.lastMonth ? 0 : amount
  }));
  const through = (events) =>
    available(pension).availableRetirementPrincipal + sum(events.map((e) => e.amount));
  assert.equal(bridge, pension.expected.bridgeMonths);
  assert.equal(bridge * r.monthlySpending, pension.expected.bridgeSpend);
  assert.equal(target, pension.expected.retirementTarget);
  assert.equal(through(original), pension.expected.baselineRetirementAssets);
  assert.equal(target - through(original), pension.expected.baselineRetirementGap);
  assert.equal(through(paused), pension.expected.pausedRetirementAssets);
  assert.equal(target - through(paused), pension.expected.pausedRetirementGap);
  assert.equal(through(original) - through(paused), pension.expected.gapIncrease);
  assert.deepEqual(
    original.filter((event, i) => event.amount !== paused[i].amount).map((event) => event.month),
    pension.expected.removedSavingMonths
  );
  assert.equal(pension.pause.livingCostsFundedSeparately, true);
  assert.equal(JSON.stringify(original), copy);
});

test('FIRE schedules charge the whole cost after temporary part-time income ends', () => {
  const r = fire.retirement;
  function project(stop, partTime) {
    let balance =
      available(fire).availableRetirementPrincipal + (stop - r.ageNow) * 12 * r.monthlySaving;
    return span((r.untilAge - stop) * 12).map((month) => {
      const income =
        partTime && month <= (r.partTimeUntilAge - stop) * 12 ? r.monthlyPartTimeNetIncome : 0;
      return (balance -= r.monthlySpending - income);
    });
  }
  const ages = span(r.untilAge - r.ageNow).map((n) => r.ageNow + n - 1);
  const earliest = (partTime) =>
    ages.find((age) => project(age, partTime).every((balance) => balance >= 0));
  assert.equal(earliest(false), fire.expected.earliestStopAge);
  assert.equal(earliest(true), fire.expected.earliestPartTimeAge);
  const early = project(fire.expected.earliestStopAge - 1, false);
  assert.equal(-early.at(-1), fire.expected.stopAge49Gap);
  assert.equal(
    early.findIndex((balance) => balance < 0) + 1,
    fire.expected.stopAge49FirstShortfallMonth
  );
  const partial = project(fire.expected.earliestPartTimeAge, true);
  assert.equal(
    partial[(r.partTimeUntilAge - fire.expected.earliestPartTimeAge) * 12 - 1],
    fire.expected.partTimeIncomeEndBalance
  );
  assert.equal(partial.at(-1), fire.expected.partTimeAge48EndBalance);
});

test('same 3M principal reaches month 301 before the first stress deficit', () => {
  const principal = available(stress).availableRetirementPrincipal;
  const r = stress.retirement;
  assert.equal(
    principal - r.remainingMonths * r.monthlySpending,
    stress.expected.baselineEndBalance
  );
  assert.equal(
    Math.floor(principal / r.stressMonthlySpending) + 1,
    stress.expected.stressFirstShortfallMonth
  );
  assert.equal(
    r.remainingMonths * r.stressMonthlySpending - principal,
    stress.expected.stressEndShortfall
  );
});

test('housing cost changes with actual budgets, not city names; move cost occurs once', () => {
  const h = cases.housingComparisons;
  for (const c of h.cases) {
    assert.deepEqual(
      c.monthlyBudgets.map((budget) => 12 * (budget - h.monthlyIncome)),
      c.expectedFirstYearFunding
    );
  }
  assert.equal(h.cases[0].cities[0], h.cases[0].cities[1]);
  assert.notEqual(h.cases[1].cities[0], h.cases[1].cities[1]);
  const moved = sum(
    span(12).map((month) => {
      const budget =
        month < h.move.firstMonthAtDestination ? h.higherHousingBudget : h.lowerHousingBudget;
      return (
        budget -
        h.monthlyIncome +
        (month === h.move.firstMonthAtDestination ? h.move.oneTimeCost : 0)
      );
    })
  );
  assert.equal(moved, h.expectedMoveYearFunding);
});

test('planned family-time control distinguishes a personal constraint from financial input', () => {
  const spec = cases.plannedWorkbench;
  assert.deepEqual(spec.entries, ['wealth', 'life']);
  const time = spec.weeklyFamilyTimeControl;
  assert.notEqual(time.requiredA, time.requiredB);
  assert.equal(Math.max(0, time.requiredA - time.available), time.expectedShortfallA);
  assert.equal(Math.max(0, time.requiredB - time.available), time.expectedShortfallB);
});

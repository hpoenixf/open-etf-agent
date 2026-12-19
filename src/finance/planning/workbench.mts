import { z } from 'zod';
import { budget } from './budget.mts';
import { assumptions, compareStopAges, retirementScenario } from './retirement-scenarios.mts';

// Household amounts stay in this request. No account data or conversation context is read.
const amount = z
  .string()
  .regex(/^(0|[1-9]\d{0,8})(\.\d{1,2})?$/)
  .transform((value) => {
    const [whole, minor = ''] = value.split('.');
    return Number(whole) * 100 + Number(minor.padEnd(2, '0'));
  });
const age = z.int().min(0).max(125);
const input = z.strictObject({
  principal: amount,
  monthlySaving: amount,
  monthlySpending: amount,
  budget: amount.optional(),
  currentAge: age,
  stopAge: age,
  planThroughAge: age,
  pension: z.union([
    z.strictObject({ kind: z.literal('excluded') }),
    z.strictObject({ kind: z.literal('specified'), fromAge: age, monthly: amount })
  ]),
  firstYearIncomeLoss: amount.optional()
});
export function planningPreview(raw: unknown) {
  const i = input.parse(raw);
  if (
    i.stopAge <= i.currentAge ||
    i.stopAge >= i.planThroughAge ||
    (i.firstYearIncomeLoss ?? 0) > i.monthlySaving
  )
    throw Error('Check ages and first year');
  const plan = assumptions.parse({
    currentAge: i.currentAge,
    planThroughAge: i.planThroughAge,
    principalCents: i.principal,
    monthlySavingCents: i.monthlySaving,
    monthlySpendingCents: i.monthlySpending,
    monthlyBudgetCents: i.budget,
    annualNetReturnBps: 0,
    annualInflationBps: 0,
    pension:
      i.pension.kind === 'excluded'
        ? i.pension
        : { kind: 'specified', fromAge: i.pension.fromAge, monthlyCents: i.pension.monthly }
  });
  const path = { stopAge: i.stopAge };
  const baseline = retirementScenario({ plan, path });
  if (baseline.minimumMonthlySavingCents == null) throw Error('Missing monthly projection');
  const selected = compareStopAges({
    plan,
    firstAge: i.currentAge,
    lastAge: i.planThroughAge - 1
  }).full;
  const firstYearSavingCents = i.monthlySaving - (i.firstYearIncomeLoss ?? 0);
  const alternative =
    i.firstYearIncomeLoss === undefined
      ? null
      : retirementScenario({ plan, path: { ...path, firstYearSavingCents } });
  return {
    target: baseline.requiredPrincipalCents,
    projected: baseline.projectedPrincipalCents,
    gap: baseline.gapCents,
    minimum: baseline.minimumMonthlySavingCents,
    budgetMargin: baseline.budgetMarginCents ?? null,
    earliestAge: selected.earliestAge,
    atLowerBound: selected.atLowerBound,
    comparison: alternative
      ? {
          gap: alternative.gapCents,
          delta: String(BigInt(alternative.gapCents) - BigInt(baseline.gapCents)),
          months: Array.from({ length: 12 }, (_, n) => ({
            month: n + 1,
            baseline: i.monthlySaving,
            changed: firstYearSavingCents
          }))
        }
      : null
  };
}

// The short cash-floor example uses the same monthly budget engine as the offline CLI.
export function planningExamples() {
  const source = { kind: 'synthetic', ref: 'cash-floor' };
  const opening = budget({
    asOf: '2025-12-31',
    floor: { cents: 5000000, source },
    assets: [
      { id: 'cash', kind: 'liquid-cash', availableFrom: null, cents: 6000000, source },
      { id: 'locked', kind: 'restricted', availableFrom: '2027-01-31', cents: 24000000, source }
    ],
    events: [
      { id: 'net', kind: 'income', start: 1, end: 12, cents: 400000, status: 'assumed', source },
      { id: 'bill', kind: 'expense', start: 4, end: 4, cents: 2000000, status: 'assumed', source }
    ]
  });
  return {
    availableYuan: 100000 - 30000 - 20000,
    additionalYuan: opening.result.monthlyAdditional,
    bindingMonth: opening.result.bindingMonth
  };
}

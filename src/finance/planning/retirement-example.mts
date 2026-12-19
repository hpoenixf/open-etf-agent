import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const referenceUrl = new URL(
  '../../../fixtures/wealth-life/reference-cases.v1.json',
  import.meta.url
);

function yuan(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new Error('RETIREMENT_REFERENCE_INVALID');
  return value;
}
export function syntheticRetirementExample(pause: boolean) {
  const bytes = readFileSync(referenceUrl);
  const reference = JSON.parse(bytes.toString('utf8'));
  if (
    reference.schemaVersion !== 'fundlix-wealth-life-reference@1' ||
    reference.provenance !== 'synthetic'
  )
    throw new Error('RETIREMENT_REFERENCE_INVALID');
  const household = reference.households.find((h: { id: string }) => h.id === 'pension-bridge');
  const { assets, allocations, retirement } = household;
  const allocated = Object.values(allocations)
    .map(yuan)
    .reduce((total, amount) => total + amount, 0);
  const input = {
    schemaVersion: 'retirement-gap@1',
    currency: 'CNY',
    annualNetReturnBps: reference.assumptions.annualReturn,
    annualInflationBps: reference.assumptions.annualInflation,
    currentAge: retirement.ageNow,
    stopWorkAge: retirement.stopAge,
    planThroughAge: retirement.untilAge,
    availableRetirementPrincipal: String(yuan(assets.cash) - allocated),
    monthlySaving: String(yuan(retirement.monthlySaving)),
    monthlySpending: String(yuan(retirement.monthlySpending)),
    pension: {
      kind: 'specified',
      startsAtAge: retirement.pensionAge,
      monthlyAmount: String(yuan(retirement.monthlyPension))
    },
    ...(pause ? { savingPause: household.pause } : {})
  };
  return {
    input,
    source: {
      kind: 'synthetic' as const,
      path: 'fixtures/wealth-life/reference-cases.v1.json',
      version: reference.schemaVersion,
      caseId: household.id,
      sha256: createHash('sha256').update(bytes).digest('hex')
    }
  };
}

import { readFileSync } from 'node:fs';
import { projectRetirementGap } from './retirement-gap.mts';

const help =
  'Usage: node src/finance/planning/retirement-gap-cli.mts --example [--pause-first-year]\n' +
  '       node src/finance/planning/retirement-gap-cli.mts --input FILE|-';
function yuan(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new Error('RETIREMENT_REFERENCE_INVALID');
  return value;
}
function example(pause: boolean) {
  const reference = JSON.parse(
    readFileSync(
      new URL('../../../fixtures/wealth-life/reference-cases.v1.json', import.meta.url),
      'utf8'
    )
  );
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
  return {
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
}

const args = process.argv.slice(2);
try {
  if (args.length === 1 && args[0] === '--help') console.log(help);
  else if (
    args[0] === '--example' &&
    (args.length === 1 || (args.length === 2 && args[1] === '--pause-first-year'))
  ) {
    console.log(
      JSON.stringify(
        { mode: 'synthetic', ...projectRetirementGap(example(args.length === 2)) },
        null,
        2
      )
    );
  } else if (args.length === 2 && args[0] === '--input') {
    const input = JSON.parse(readFileSync(args[1] === '-' ? 0 : args[1], 'utf8'));
    console.log(
      JSON.stringify({ mode: 'manual-scenario', ...projectRetirementGap(input) }, null, 2)
    );
  } else {
    console.error(help);
    process.exitCode = 1;
  }
} catch (error) {
  console.error(
    error instanceof Error && /^RETIREMENT_[A-Z_]+$/.test(error.message)
      ? error.message
      : 'RETIREMENT_INVALID_INPUT'
  );
  process.exitCode = 1;
}

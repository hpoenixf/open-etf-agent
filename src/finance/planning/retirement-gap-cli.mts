import { readFileSync } from 'node:fs';
import { projectRetirementGap } from './retirement-gap.mts';
import { syntheticRetirementExample } from './retirement-example.mts';

const help =
  'Usage: node src/finance/planning/retirement-gap-cli.mts --example [--pause-first-year]\n' +
  '       node src/finance/planning/retirement-gap-cli.mts --input FILE|-';
const args = process.argv.slice(2);
try {
  if (args.length === 1 && args[0] === '--help') console.log(help);
  else if (
    args[0] === '--example' &&
    (args.length === 1 || (args.length === 2 && args[1] === '--pause-first-year'))
  ) {
    console.log(
      JSON.stringify(
        {
          mode: 'synthetic',
          ...projectRetirementGap(syntheticRetirementExample(args.length === 2).input)
        },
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

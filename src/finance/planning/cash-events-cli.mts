import { readFileSync } from 'node:fs';
import { projectCashEvents } from './cash-events.mts';

const help = 'Usage: node src/finance/planning/cash-events-cli.mts --input FILE|-';
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--help') {
  console.log(help);
} else {
  try {
    if (args.length !== 2 || args[0] !== '--input') throw new Error(help);
    const input = readFileSync(args[1] === '-' ? 0 : args[1], 'utf8');
    const result = projectCashEvents(JSON.parse(input));
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    const message =
      error instanceof Error && /^CASH_[A-Z_]+$/.test(error.message)
        ? error.message
        : 'CASH_EVENT_INVALID_INPUT';
    console.error(message);
    process.exitCode = 1;
  }
}

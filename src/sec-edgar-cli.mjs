import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSecEdgarReader, SecEdgarError } from './finance/sec-edgar-annual-revenue.mts';

const usage = 'Usage: node src/sec-edgar-cli.mjs --issuer AAPL --period-end YYYY-MM-DD';
export async function runSecEdgar(
  args,
  { env = process.env, reader, stdout = process.stdout, stderr = process.stderr } = {}
) {
  if (args.length === 1 && args[0] === '--help') {
    stdout.write(
      usage + '\nSet FUNDLIX_SEC_USER_AGENT to your name and email for SEC fair access.\n'
    );
    return 0;
  }
  if (args.length !== 4 || args[0] !== '--issuer' || args[2] !== '--period-end') {
    stderr.write(usage + '\n');
    return 2;
  }
  try {
    const source = reader ?? createSecEdgarReader({ userAgent: env.FUNDLIX_SEC_USER_AGENT });
    const result = await source.annualRevenue({ issuer: args[1], periodEnd: args[3] });
    stdout.write(JSON.stringify(result, null, 2) + '\n');
    return 0;
  } catch (error) {
    const code = error instanceof SecEdgarError ? error.code : 'SEC_UNEXPECTED_ERROR';
    stderr.write(code + '\n');
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await runSecEdgar(process.argv.slice(2));
}

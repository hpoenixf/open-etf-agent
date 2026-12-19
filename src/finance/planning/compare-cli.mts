import { capitalCalls } from './capital-calls.mts';
import { surrender } from './surrender.mts';
import { protection } from './protection.mts';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { digest } from '../../portfolio-ledger/model.mts';
import { sensitivity } from './budget.mts';
import { compareHousing, compareCareer } from './paths.mts';
import { liquidity } from './liquidity.mts';
import { checkGoals } from './goals.mts';

const methods = new Map<string, (raw: unknown) => unknown>([
  ['cash', sensitivity],
  ['housing', compareHousing],
  ['career', compareCareer],
  ['goals', checkGoals],
  ['liquidity', liquidity],
  ['calls', capitalCalls],
  ['surrender', surrender],
  ['protection', protection]
]);
function run(method: string, input: unknown) {
  const execute = methods.get(method);
  if (!execute) throw Error();
  const result = execute(input);
  const receipt = { schemaVersion: 'planning-comparison@1', method, input, result };
  return { ...receipt, sha256: digest(receipt) };
}
try {
  const [action, file, ...extra] = process.argv.slice(2);
  if (!file || extra.length) throw Error();
  const bytes = readFileSync(file === '-' ? 0 : file);
  if (bytes.length > 8 * 1024 * 1024) throw Error();
  const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (action === 'verify') {
    if (!isDeepStrictEqual(data, run(data.method, data.input))) throw Error();
    console.log('Verified planning-comparison@1');
  } else {
    const output = JSON.stringify(run(action, data), null, 2);
    if (Buffer.byteLength(output) + 1 > 8 * 1024 * 1024) throw Error();
    console.log(output);
  }
} catch {
  console.error(
    'Invalid scenario or inconsistent receipt. Usage: compare-cli.mts cash|housing|career|goals|liquidity|calls|surrender|protection|verify FILE|-'
  );
  process.exitCode = 1;
}

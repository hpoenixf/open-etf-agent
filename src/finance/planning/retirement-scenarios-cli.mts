import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { digest } from '../../portfolio-ledger/model.mts';
import { retirementScenario, compareStopAges } from './retirement-scenarios.mts';
import { regionalRetirement } from './retirement-region.mts';

function evaluate(method: string, input: unknown) {
  const execute = new Map<string, (raw: unknown) => unknown>([
    ['project', retirementScenario],
    ['ages', compareStopAges],
    ['region', regionalRetirement]
  ]).get(method);
  if (!execute) throw Error();
  const receipt = {
    schemaVersion: 'retirement-scenario@1',
    currency: 'CNY',
    unit: 'cents',
    method,
    input,
    result: execute(input)
  };
  return { ...receipt, sha256: digest(receipt) };
}
try {
  const [method, path, pin, ...extra] = process.argv.slice(2);
  if (!path || extra.length || (method === 'verify') !== Boolean(pin)) throw Error();
  const bytes = readFileSync(path === '-' ? 0 : path);
  if (bytes.length > 8 * 1024 * 1024) throw Error();
  const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (method === 'verify') {
    if (data.sha256 !== pin || !isDeepStrictEqual(data, evaluate(data.method, data.input)))
      throw Error();
    console.log('Verified retirement-scenario@1');
  } else {
    const output = JSON.stringify(evaluate(method, data), null, 2);
    if (Buffer.byteLength(output) + 1 > 8 * 1024 * 1024) throw Error();
    console.log(output);
  }
} catch {
  console.error(
    'Check scenario dates, amounts, rule eligibility and receipt. Usage: retirement-scenarios-cli.mts project|ages|region FILE|- or verify FILE|- SHA256'
  );
  process.exitCode = 1;
}

import {open, constants, realpath} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {openFinancialClaimSources, verifyProjectFinancialClaims} from './financial-claim-sources.mjs';
import {FINANCIAL_CLAIM_SCHEMA, FINANCIAL_VERIFICATION_LIMITS} from './financial-claim-verification.mjs';

export const FINANCIAL_VERIFY_HELP = `Retained financial evidence verification (offline, read-only)

  node src/financial-verify-cli.mjs cells --project DIR --manifest SHA [--page N] [--after REF] [--limit N]
  node src/financial-verify-cli.mjs verify --project DIR --manifest SHA --claims FILE [--decimal-places N]

Use source import from the existing Research CLI before this command. Verification
reads only the retained manifest/PDF snapshot. It does not rerun the Agent, acquire
sources, change saved answers, or certify unlisted numbers. Every result is JSON.
Exit 0 means verification ran (inspect item statuses); exit 1 means it could not run.
`;
const fail = code => {throw Object.assign(new Error(code), {code});};
const integer = (value, min, max) => {
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)$/.test(value)) fail('FINANCIAL_CLI_INTEGER_INVALID');
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < min || number > max) fail('FINANCIAL_CLI_INTEGER_INVALID');
  return number;
};
export function parseFinancialVerifyArguments(args) {
  if (!args.length || args.length === 1 && ['help', '--help', '-h'].includes(args[0])) return {help: true};
  const [command, ...rest] = args;
  const choices = command === 'cells' ? ['project', 'manifest', 'page', 'after', 'limit'] : command === 'verify' ? ['project', 'manifest', 'claims', 'decimal-places'] : null;
  if (!choices) fail('FINANCIAL_CLI_COMMAND_INVALID');
  const options = {};
  for (let i = 0; i < rest.length; i += 2) {
    const key = rest[i]?.slice(2), value = rest[i + 1];
    if (!rest[i].startsWith('--') || !choices.includes(key) || Object.hasOwn(options, key) || !value || value.startsWith('--') || value.includes('\0')) fail('FINANCIAL_CLI_ARGUMENT_INVALID');
    options[key] = value;
  }
  if (!options.project || !/^[a-f0-9]{64}$/.test(options.manifest ?? '') || command === 'verify' && !options.claims) fail('FINANCIAL_CLI_REQUIRED_ARGUMENT');
  return {command, options};
}
async function readClaims(path) {
  const selected = resolve(path);
  if (await realpath(selected) !== selected) fail('FINANCIAL_CLI_UNSAFE_FILE');
  const file = await open(selected, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await file.stat({bigint: true});
    if (!before.isFile() || before.size > BigInt(FINANCIAL_VERIFICATION_LIMITS.bytes)) fail('FINANCIAL_CLI_UNSAFE_FILE');
    const bytes = Buffer.alloc(FINANCIAL_VERIFICATION_LIMITS.bytes + 1);
    let length = 0;
    while (length < bytes.length) {const read = await file.read(bytes, length, bytes.length - length); if (!read.bytesRead) break; length += read.bytesRead;}
    const after = await file.stat({bigint: true});
    if (length > FINANCIAL_VERIFICATION_LIMITS.bytes || before.size !== BigInt(length) || ['size', 'mtimeNs', 'ctimeNs'].some(k => before[k] !== after[k])) fail('FINANCIAL_CLI_FILE_CHANGED');
    let value;
    try {value = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes.subarray(0, length)));} catch {fail('FINANCIAL_CLI_JSON_INVALID');}
    if (!value || Object.keys(value).sort().join(',') !== 'claims,schemaVersion' || value.schemaVersion !== FINANCIAL_CLAIM_SCHEMA) fail('FINANCIAL_CLI_CLAIMS_INVALID');
    return value.claims;
  } finally {await file.close();}
}
export async function runFinancialVerifyCli(args, {stdout = process.stdout, stderr = process.stderr} = {}) {
  try {
    const parsed = parseFinancialVerifyArguments(args);
    if (parsed.help) {stdout.write(FINANCIAL_VERIFY_HELP); return 0;}
    const {command, options: o} = parsed;
    const source = {projectDir: resolve(o.project), manifestSha256: o.manifest};
    let result;
    if (command === 'cells') {
      const owner = await openFinancialClaimSources(source);
      result = owner.list({...('page' in o ? {page: integer(o.page, 1, 16)} : {}), ...('limit' in o ? {limit: integer(o.limit, 1, 128)} : {}), ...(o.after ? {after: o.after} : {})});
    } else {
      const claims = await readClaims(o.claims);
      result = await verifyProjectFinancialClaims({...source, claims, ...('decimal-places' in o ? {displayPlaces: integer(o['decimal-places'], 0, 8)} : {})});
    }
    stdout.write(JSON.stringify(result) + '\n');
    return 0;
  } catch (error) {
    const code = typeof error?.code === 'string' && /^(FINANCIAL|PROJECT_SOURCE|PDF)_[A-Z_]{1,70}$/.test(error.code) ? error.code : 'FINANCIAL_VERIFICATION_UNAVAILABLE';
    stderr.write(JSON.stringify({error: code}) + '\n');
    return 1;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = await runFinancialVerifyCli(process.argv.slice(2));

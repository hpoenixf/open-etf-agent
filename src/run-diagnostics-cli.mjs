import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {diagnoseRun, queryDiagnosticTimeline} from './run-diagnostics.mjs';
import {readRunDiagnostics} from './run-diagnostics-reader.mjs';

const help = `Read-only Run diagnostics; every output is redacted metadata.
  node src/run-diagnostics-cli.mjs inspect --project DIR --run ID [--output NEW_FILE]
  node src/run-diagnostics-cli.mjs replay --input FILE [--output NEW_FILE]
  Either command: [--stage STAGE] [--state STATE] [--after N] [--limit N]
  Query pages are tied to receiptSha256; --expected-receipt SHA rejects changed inputs.
No model/tool execution, production mutation, raw logs, prompt text or answer text is exported.
`;
async function readInput(path) {
  const handle = await open(resolve(path), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw new Error('DIAGNOSTIC_INPUT_LIMIT');
    const bytes = Buffer.alloc(stat.size + 1);
    let at = 0;
    while (at < bytes.length) {const chunk = await handle.read(bytes, at, bytes.length - at, at); if (!chunk.bytesRead) break; at += chunk.bytesRead;}
    if (at !== stat.size) throw new Error('DIAGNOSTIC_INPUT_CHANGED');
    return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes.subarray(0, at)));
  } finally {await handle.close();}
}
const numeric = (value, fallback) => value === undefined ? fallback : /^\d{1,9}$/.test(value) ? Number(value) : NaN;

export async function runDiagnosticsCli(args, {stdout = process.stdout, stderr = process.stderr} = {}) {
  if (!args.length || args.length === 1 && ['--help', 'help'].includes(args[0])) {stdout.write(help); return 0;}
  try {
    const [command, ...rest] = args;
    if (!['inspect', 'replay'].includes(command)) throw new Error('DIAGNOSTIC_COMMAND');
    const {values, tokens} = parseArgs({args: rest, options: {project: {type: 'string'}, run: {type: 'string'}, input: {type: 'string'},
      output: {type: 'string'}, stage: {type: 'string'}, state: {type: 'string'}, after: {type: 'string'}, limit: {type: 'string'},
      'expected-receipt': {type: 'string'}}, tokens: true});
    if (tokens.length !== Object.keys(values).length || command === 'inspect' && (!values.project || !values.run || values.input) ||
        command === 'replay' && (!values.input || values.project || values.run)) throw new Error('DIAGNOSTIC_OPTIONS');
    let receipt;
    if (command === 'inspect') receipt = await readRunDiagnostics({projectDir: values.project, runId: values.run});
    else {
      const input = await readInput(values.input);
      if (input?.schemaVersion !== 'run-diagnostic-replay@1') throw new Error('DIAGNOSTIC_REPLAY_SCHEMA');
      receipt = diagnoseRun({...input, mode: 'metadata-replay'});
    }
    if (values['expected-receipt'] !== undefined && values['expected-receipt'] !== receipt.receiptSha256) throw new Error('DIAGNOSTIC_RECEIPT_CHANGED');
    const query = ['stage', 'state', 'after', 'limit'].some(key => values[key] !== undefined);
    const output = query ? queryDiagnosticTimeline(receipt, {stage: values.stage, state: values.state,
      after: numeric(values.after, 0), limit: numeric(values.limit, 100)}) : receipt;
    const bytes = JSON.stringify(output, null, 2) + '\n';
    if (values.output) {
      const file = await open(resolve(values.output), 'wx', 0o600);
      try {await file.writeFile(bytes); await file.sync();} finally {await file.close();}
    }
    stdout.write(bytes);
    return 0;
  } catch (error) {
    const safe = new Set(['DIAGNOSTIC_INPUT_LIMIT', 'DIAGNOSTIC_INPUT_CHANGED', 'DIAGNOSTIC_COMMAND', 'DIAGNOSTIC_OPTIONS',
      'DIAGNOSTIC_REPLAY_SCHEMA', 'DIAGNOSTIC_RECEIPT_CHANGED', 'DIAGNOSTIC_EVENT_CONFLICT', 'DIAGNOSTIC_DELIVERY_CONFLICT',
      'DIAGNOSTIC_DELIVERY_GAP', 'DIAGNOSTIC_ADMISSION_LIMIT', 'INVALID_DIAGNOSTIC_INPUT', 'INVALID_DIAGNOSTIC_QUERY',
      'INVALID_DIAGNOSTIC_SELECTION']);
    stderr.write(JSON.stringify({error: safe.has(error?.message) ? error.message : error?.code === 'EEXIST' ? 'DIAGNOSTIC_OUTPUT_EXISTS' : 'DIAGNOSTIC_READ_FAILED'}) + '\n');
    return 1;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await runDiagnosticsCli(process.argv.slice(2));
}

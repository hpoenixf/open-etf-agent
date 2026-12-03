import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {parseArgs} from 'node:util';
import {alignMarketComparison, marketAlignmentCsv} from './market-alignment.mjs';

const usage = 'Usage: node src/market-alignment-cli.mjs --input FILE [--format json|csv]\n';
async function loadInput(path) {
  const max = 16 * 1024 * 1024;
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > max) throw new Error('INVALID_INPUT_FILE');
    const buffer = Buffer.alloc(stat.size + 1);
    let at = 0;
    while (at < buffer.length) {
      const {bytesRead} = await handle.read(buffer, at, buffer.length - at, at);
      if (!bytesRead) break;
      at += bytesRead;
    }
    if (at !== stat.size) throw new Error('INPUT_SIZE_CHANGED');
    return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(buffer.subarray(0, at)));
  } finally { await handle.close(); }
}

if (process.argv.length === 3 && process.argv[2] === '--help') process.stdout.write(usage);
else try {
  const {values, tokens} = parseArgs({options: {input: {type: 'string'}, format: {type: 'string'}}, tokens: true});
  const format = values.format ?? 'json';
  if (!values.input || tokens.length !== Object.keys(values).length || !['json', 'csv'].includes(format)) throw new Error('INVALID_OPTIONS');
  const result = alignMarketComparison(await loadInput(values.input));
  process.stdout.write(format === 'csv' ? marketAlignmentCsv(result) : JSON.stringify(result, null, 2) + '\n');
} catch (error) {
  process.stderr.write((/^[A-Z_]{3,80}$/.test(error.message) ? error.message : 'MARKET_ALIGNMENT_FAILED') + '\n' + usage);
  process.exitCode = 1;
}

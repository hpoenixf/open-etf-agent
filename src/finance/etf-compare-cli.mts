import { createHash } from 'node:crypto';
import { renderEtfComparisonReport } from './etf-compare-report.mts';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { extname } from 'node:path';
import { parseArgs } from 'node:util';
import { compareEtfSnapshots, parseEtfSnapshot } from './etf-compare.mts';

const usage =
  'Usage: node src/etf-compare-cli.mjs --left FILE --right FILE --start YYYY-MM-DD --end YYYY-MM-DD [--format json|html|csv]\n';
async function load(path: string) {
  const max = 2 * 1024 * 1024;
  const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const { size } = await handle.stat().then((stat) => {
      if (!stat.isFile() || stat.size > max) throw new Error('INVALID_INPUT_FILE');
      return stat;
    });
    const buffer = Buffer.alloc(size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== size) throw new Error('INPUT_SIZE_CHANGED');
    const raw = buffer.subarray(0, offset);
    return {
      snapshot: parseEtfSnapshot(
        new TextDecoder('utf8', { fatal: true }).decode(raw),
        extname(path).slice(1).toLowerCase()
      ),
      digest: createHash('sha256').update(raw).digest('hex')
    };
  } finally {
    await handle.close();
  }
}
function renderCsv({ holdings, sectors, fees, returns }: ReturnType<typeof compareEtfSnapshots>) {
  const rows = [
    ['metric', 'value', 'unit', 'status'],
    ['holdings_overlap', holdings.status === 'ok' ? holdings.value : '', 'bps', holdings.status],
    ['sector_overlap', sectors.status === 'ok' ? sectors.value : '', 'bps', sectors.status],
    ['annual_fee_difference', fees.status === 'ok' ? fees.value : '', 'bps', fees.status],
    [
      'interval_return_difference',
      returns.status === 'ok' ? returns.difference : '',
      'decimal-return',
      returns.status
    ]
  ];
  return rows.map((row) => row.join(',')).join('\r\n') + '\r\n';
}

if (process.argv.length === 3 && process.argv[2] === '--help') process.stdout.write(usage);
else
  try {
    const { values, tokens } = parseArgs({
      options: {
        left: { type: 'string' },
        right: { type: 'string' },
        start: { type: 'string' },
        end: { type: 'string' },
        format: { type: 'string' }
      },
      tokens: true
    });
    const format = values.format ?? 'json';
    if (
      tokens.length !== Object.keys(values).length ||
      !values.left ||
      !values.right ||
      !values.start ||
      !values.end ||
      !['json', 'html', 'csv'].includes(format)
    )
      throw new Error('INVALID_OPTIONS');
    const [left, right] = await Promise.all([load(values.left), load(values.right)]);
    const comparison = compareEtfSnapshots(left.snapshot, right.snapshot, {
      start: values.start,
      end: values.end
    });
    process.stdout.write(
      format === 'html'
        ? renderEtfComparisonReport(comparison, [left.digest, right.digest])
        : format === 'csv'
          ? renderCsv(comparison)
          : JSON.stringify(comparison, null, 2) + '\n'
    );
  } catch (error) {
    process.stderr.write(
      (error instanceof Error && /^[A-Z_]{3,60}$/.test(error.message)
        ? error.message
        : 'ETF_COMPARISON_FAILED') +
        '\n' +
        usage
    );
    process.exitCode = 1;
  }

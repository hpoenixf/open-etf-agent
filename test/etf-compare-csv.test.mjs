import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const alpha = 'fixtures/etf-compare/alpha.json';
const beta = 'fixtures/etf-compare/beta.csv';
const compareCsv = (left = alpha, right = beta) =>
  spawnSync(
    process.execPath,
    [
      'src/etf-compare-cli.mjs',
      '--left',
      left,
      '--right',
      right,
      '--start',
      '2026-10-01',
      '--end',
      '2026-10-31',
      '--format',
      'csv'
    ],
    { encoding: 'utf8' }
  );

test('ETF comparison CSV has a fixed four-metric schema and exact synthetic values', () => {
  const result = compareCsv();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    result.stdout,
    [
      'metric,value,unit,status',
      'holdings_overlap,8000,bps,ok',
      'sector_overlap,9000,bps,ok',
      'annual_fee_difference,10,bps,ok',
      'interval_return_difference,0.05,decimal-return,ok',
      ''
    ].join('\r\n')
  );
});

test('ETF comparison CSV leaves missing and incomparable metrics blank', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'etf-csv-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const left = JSON.parse(await readFile(alpha, 'utf8'));
  left.fundId = '=SYNTHETIC_TEXT_NOT_FOR_EXPORT';
  left.feeBps = null;
  // Same dates, but unmatched return bases mean the requested window is not comparable.
  left.series.basis = 'nav-price';
  const file = join(root, 'incompatible-window.json');
  await writeFile(file, JSON.stringify(left));
  const result = compareCsv(file);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    result.stdout,
    [
      'metric,value,unit,status',
      'holdings_overlap,8000,bps,ok',
      'sector_overlap,9000,bps,ok',
      'annual_fee_difference,,bps,missing',
      'interval_return_difference,,decimal-return,incomparable',
      ''
    ].join('\r\n')
  );
  assert.ok(!result.stdout.includes(root));
  assert.ok(!result.stdout.includes(left.fundId));
  left.feeBps = 10;
  await writeFile(file, JSON.stringify(left));
  const zero = compareCsv(file);
  assert.equal(zero.status, 0, zero.stderr);
  assert.ok(zero.stdout.includes('annual_fee_difference,0,bps,ok\r\n'));
});

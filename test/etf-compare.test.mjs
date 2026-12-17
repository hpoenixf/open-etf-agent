import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { compareEtfSnapshots, parseEtfSnapshot } from '../src/finance/etf-compare.mjs';

const leftPath = 'fixtures/etf-compare/alpha.json',
  rightPath = 'fixtures/etf-compare/beta.csv';
const left = JSON.parse(await readFile(leftPath, 'utf8'));
const csv = await readFile(rightPath, 'utf8');
const right = parseEtfSnapshot(csv, 'csv');
const window = { start: '2026-10-01', end: '2026-10-31' };
test('hand calculation preserves share classes and all inputs', () => {
  const result = compareEtfSnapshots(left, right, window);
  assert.deepEqual(
    result.snapshots.map((s) => s.shareClassId),
    ['alpha-a', 'beta-i']
  );
  assert.equal(result.fees.value, 10);
  assert.equal(result.holdings.value, 8000);
  assert.equal(result.sectors.value, 9000);
  assert.equal(result.returns.left, 0.08);
  assert.equal(result.returns.right, 0.03);
  assert.equal(result.returns.difference, 0.05);
  assert.equal(result.returns.inputs.left.start, 100);
  assert.equal(result.returns.inputs.right.end, 206);
});
test('overlap survives swapping snapshots and reordering holdings rows', () => {
  const swapped = compareEtfSnapshots(right, left, window);
  assert.equal(swapped.holdings.value, 8000);
  assert.equal(swapped.sectors.value, 9000);
  assert.equal(swapped.fees.value, -10);
  assert.equal(swapped.returns.difference, -0.05);

  const reorderedLeft = structuredClone(left);
  reorderedLeft.holdings.weights.reverse();
  assert.notDeepEqual(reorderedLeft.holdings.weights, left.holdings.weights);
  const reordered = compareEtfSnapshots(reorderedLeft, right, window);
  assert.equal(reordered.holdings.value, 8000);
  assert.equal(reordered.sectors.value, 9000);
  assert.equal(reordered.fees.value, 10);
  assert.equal(reordered.returns.difference, 0.05);
});
test('missing differs from zero and comparison never crosses incompatible metadata', () => {
  const missing = structuredClone(right);
  missing.feeBps = null;
  missing.holdings = null;
  missing.series.values.pop();
  const result = compareEtfSnapshots(left, missing, window);
  assert.deepEqual(result.fees.missing, ['right.feeBps']);
  assert.deepEqual(result.holdings.missing, ['right.holdings']);
  assert.deepEqual(result.returns.missing, ['right.series.end']);
  for (const patch of [
    { currency: 'USD', series: { ...right.series, currency: 'USD' } },
    { asOf: '2026-11-01' }
  ]) {
    const bad = compareEtfSnapshots(left, { ...right, ...patch }, window);
    for (const key of ['fees', 'holdings', 'sectors', 'returns'])
      assert.equal(bad[key].status, 'incomparable');
  }
  const zero = compareEtfSnapshots(left, { ...right, feeBps: 0 }, window);
  assert.equal(zero.fees.value, 20);
});
test('malformed data and mixed series identities fail before calculation', () => {
  assert.throws(
    () =>
      compareEtfSnapshots(
        left,
        { ...right, series: { ...right.series, shareClassId: left.shareClassId } },
        window
      ),
    /SERIES_IDENTITY/
  );
  const basis = compareEtfSnapshots(
    left,
    { ...right, series: { ...right.series, basis: 'nav-price' } },
    window
  );
  assert.equal(basis.returns.status, 'incomparable');
  const partial = compareEtfSnapshots(
    left,
    { ...right, holdings: { ...right.holdings, coverage: 'partial' } },
    window
  );
  assert.equal(partial.holdings.status, 'missing');
  assert.throws(() => parseEtfSnapshot('kind,key,value\nmeta,asOf,"bad\n', 'csv'), /CSV/);
  assert.throws(() => compareEtfSnapshots({ ...left, asOf: '2026-02-31' }, right, window), /AS_OF/);
});
test('standalone CLI reads JSON and CRLF CSV and prints a reproducible result', () => {
  assert.deepEqual(parseEtfSnapshot(csv.replaceAll('\n', '\r\n'), 'csv'), right);
  const child = spawnSync(
    process.execPath,
    [
      'src/etf-compare-cli.mjs',
      '--left',
      leftPath,
      '--right',
      rightPath,
      '--start',
      window.start,
      '--end',
      window.end
    ],
    { encoding: 'utf8' }
  );
  assert.equal(child.status, 0, child.stderr);
  assert.equal(JSON.parse(child.stdout).holdings.value, 8000);
});
test('standalone HTML export binds inputs, retains chart and formulas, and omits local paths', async () => {
  const { createHash } = await import('node:crypto');
  const args = [
    'src/etf-compare-cli.mjs',
    '--left',
    leftPath,
    '--right',
    rightPath,
    '--start',
    window.start,
    '--end',
    window.end,
    '--format',
    'html'
  ];
  const child = spawnSync(process.execPath, args, { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  for (const path of [leftPath, rightPath]) {
    assert.ok(
      child.stdout.includes(
        createHash('sha256')
          .update(await readFile(path))
          .digest('hex')
      )
    );
    assert.ok(!child.stdout.includes(path));
  }
  assert.match(child.stdout, /<svg role="img"/);
  assert.match(child.stdout, /8% vs 3%; difference 5 pp/);
  assert.match(child.stdout, /Formulas and input values/);
  assert.match(child.stdout, /end \/ start - 1/);
  assert.match(child.stdout, /default-src 'none'/);
  assert.equal(spawnSync(process.execPath, [...args, '--format', 'json']).status, 1);
});
test('HTML escapes data markup and never draws incomparable returns', async () => {
  const { renderEtfComparisonReport } = await import('../src/finance/etf-compare-report.mjs');
  const comparison = compareEtfSnapshots(
    { ...left, fundId: '<script>alert(1)</script>' },
    { ...right, asOf: '2026-11-01' },
    window
  );
  const html = renderEtfComparisonReport(comparison, ['a'.repeat(64), 'b'.repeat(64)]);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script|<svg/);
  assert.match(html, /Incomparable: snapshot-date-mismatch/);
});

test('CSV parser preserves quoted identifiers, unknown observations and error precedence', () => {
  const quoted = csv.replace('holding,B,6000', 'holding,"B,""Class""",6000');
  const parsed = parseEtfSnapshot(quoted, 'csv');
  assert.ok(quoted !== csv);
  assert.deepEqual(
    parsed.holdings.weights.find((row) => row.id === 'B,"Class"'),
    {
      id: 'B,"Class"',
      bps: 6000
    }
  );
  const synthetic = parseEtfSnapshot(
    'kind,key,value\nmeta,fundId,X\nmeta,feeBasis,\nmeta,feeBps,0\nobservation,2026-10-01,',
    'csv'
  );
  assert.equal(synthetic.feeBasis, null);
  assert.equal(synthetic.feeBps, 0);
  assert.equal(synthetic.series.values[0].value, null);
  assert.throws(
    () => parseEtfSnapshot('bad,header\nmeta,asOf,"unclosed', 'csv'),
    /^Error: INVALID_CSV_QUOTE$/
  );
  assert.throws(
    () => parseEtfSnapshot('kind,key,value\nmeta,fundId,A\nmeta,fundId,B', 'csv'),
    /^Error: INVALID_CSV_METADATA$/
  );
  assert.throws(
    () => parseEtfSnapshot('kind,key,value\robs,one,4', 'csv'),
    /^Error: INVALID_CSV_NEWLINE$/
  );
});

test('preserves exact reasons, ordered absence, zero matches and range overflow', () => {
  const empty = structuredClone(right);
  delete empty.feeBps;
  delete empty.feeBasis;
  empty.holdings.weights[0].id += '-unmatched';
  empty.holdings.weights[1].id += '-unmatched';
  delete empty.series.values[0].value;
  empty.series.values[1].value = null;
  const result = compareEtfSnapshots({ ...left, series: null }, empty, window);
  assert.deepEqual(result.fees, {
    status: 'missing',
    value: null,
    missing: ['right.feeBps', 'right.feeBasis']
  });
  assert.equal(result.holdings.status, 'ok');
  assert.equal(result.holdings.value, 0);
  assert.deepEqual(result.holdings.inputs, []);
  assert.deepEqual(result.returns.missing, [
    'left.series',
    'right.series.start',
    'right.series.end'
  ]);

  const range = structuredClone(left);
  range.series.values[0].value = Number.MIN_VALUE;
  range.series.values[1].value = Number.MAX_VALUE;
  assert.deepEqual(compareEtfSnapshots(range, right, window).returns, {
    status: 'incomparable',
    value: null,
    missing: [],
    reason: 'numeric-range'
  });
  assert.equal(
    compareEtfSnapshots(left, { ...right, feeBasis: 'annual-management-fee' }, window).fees.reason,
    'fee-basis-mismatch'
  );
  assert.equal(
    compareEtfSnapshots(
      left,
      { ...right, holdings: { ...right.holdings, classification: 'unrelated' } },
      window
    ).holdings.reason,
    'classification-mismatch'
  );
});

test('validates snapshots in the same order before interpreting a window', () => {
  const invalid = {
    ...right,
    feeBps: -1,
    holdings: { ...right.holdings, weights: [] },
    series: { ...right.series, shareClassId: 'wrong' }
  };
  assert.throws(
    () => compareEtfSnapshots(left, invalid, { start: 'bad', end: 'bad' }),
    /^Error: INVALID_FEE$/
  );
  assert.throws(
    () => compareEtfSnapshots(left, { ...invalid, feeBps: 0 }, window),
    /^Error: INVALID_SERIES_IDENTITY$/
  );
  assert.throws(
    () => compareEtfSnapshots(left, { ...invalid, feeBps: 0, series: null }, window),
    /^Error: INVALID_WEIGHT_TOTAL$/
  );
  assert.throws(
    () => compareEtfSnapshots(left, right, { start: window.end, end: window.start }),
    /^Error: INVALID_RETURN_WINDOW$/
  );
});

test('HTML receipt binds Windows-style CSV bytes without changing the comparison', async (t) => {
  const { createHash } = await import('node:crypto');
  const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
  const dir = await mkdtemp(join(tmpdir(), 'etf-compare-crlf-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'synthetic-windows.csv');
  const raw = Buffer.from('\ufeff' + csv.replaceAll('\n', '\r\n'), 'utf8');
  await writeFile(path, raw);
  const rawDigest = digest(raw);
  const originalDigest = digest(await readFile(rightPath));
  assert.notEqual(rawDigest, originalDigest);
  assert.notEqual(rawDigest, digest(raw.subarray(3)));

  function run(rightFile) {
    const child = spawnSync(
      process.execPath,
      [
        'src/etf-compare-cli.mjs',
        '--left',
        leftPath,
        '--right',
        rightFile,
        '--start',
        window.start,
        '--end',
        window.end,
        '--format',
        'html'
      ],
      { encoding: 'utf8' }
    );
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stderr, '');
    return child.stdout;
  }

  const original = run(rightPath);
  const windows = run(path);
  assert.ok(original.includes(originalDigest));
  assert.ok(windows.includes(rawDigest));
  assert.ok(!windows.includes(originalDigest));
  assert.ok(!windows.includes(digest(raw.subarray(3))));
  assert.ok(!windows.includes(path));
  assert.ok(!windows.includes('synthetic-windows.csv'));
  assert.equal(windows, original.replace(originalDigest, rawDigest));
});

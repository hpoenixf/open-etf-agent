import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile, cp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { syntheticCatalog, makeSyntheticPlan } from '../scripts/financial-report-demo.mjs';
import {
  digest,
  jsonBytes,
  readJson,
  loadFinancialDisclosure,
  readFinancialPage
} from '../src/finance/report/financial-report-evidence.mjs';
import {
  compileFinancialDataset,
  parseFinancialNumber
} from '../src/finance/report/financial-report-metrics.mjs';
import { verifyFinancialReport } from '../src/finance/report/financial-report-report.mjs';
import { pdf } from './fixtures/native-table-pdf.mjs';

const cli = fileURLToPath(new URL('../src/financial-report-cli.mjs', import.meta.url));
const fixture = fileURLToPath(new URL('../fixtures/financial-report/', import.meta.url));
const preload = fileURLToPath(
  new URL('../scripts/financial-report-offline-guard.mjs', import.meta.url)
);
let root, workspace, catalogPath, planPath, plan, lock, report, dataset, charts;
const execute = (args, { expected = 0, offline = false } = {}) => {
  const result = spawnSync(
    process.execPath,
    [...(offline ? ['--import', preload] : []), cli, ...args],
    { encoding: 'utf8', timeout: 30000, env: { ...process.env, NODE_OPTIONS: '', TZ: 'UTC' } }
  );
  assert.equal(result.status, expected, result.stderr || result.error?.message || result.stdout);
  const text = expected === 0 ? result.stdout : result.stderr.trim().split('\n').at(-1);
  try {
    return JSON.parse(text);
  } catch {
    assert.fail(text);
  }
};
before(async () => {
  root = await mkdtemp(
    join(await import('node:fs/promises').then((fs) => fs.realpath(tmpdir())), 'financial-cli-')
  );
  workspace = join(root, 'workspace');
  catalogPath = join(root, 'catalog.json');
  planPath = join(root, 'plan.json');
  await writeFile(catalogPath, JSON.stringify(syntheticCatalog));
  execute(['init', '--workspace', workspace]);
  for (const source of syntheticCatalog.disclosures)
    execute([
      'import',
      '--workspace',
      workspace,
      '--catalog',
      catalogPath,
      '--id',
      source.id,
      '--pdf',
      join(fixture, source.id + '.pdf')
    ]);
  plan = await makeSyntheticPlan(workspace);
  await writeFile(planPath, JSON.stringify(plan));
  lock = execute(['lock', '--workspace', workspace, '--plan', planPath]);
  report = execute([
    'report',
    '--workspace',
    workspace,
    '--lock',
    lock.lockSha256,
    '--out',
    join(root, 'report')
  ]);
  dataset = await readJson(join(report.directory, 'dataset.json'));
  charts = await readJson(join(report.directory, 'charts.json'));
});
after(async () => {
  await rm(root, { recursive: true, force: true });
});

test('CLI cold path selects original material, reads a page, locks, reports, traces and reopens offline', async () => {
  const selected = execute(['catalog', '--catalog', catalogPath, '--company', 'Orion Synthetic']);
  assert.equal(selected.disclosures.length, 3);
  const listed = execute(['list', '--workspace', workspace]);
  assert.equal(listed.disclosures.length, 5);
  const search = execute(['search', '--workspace', workspace, '--query', 'Lyra income']);
  assert.equal(search.schemaVersion, 'current-knowledge-query@1');
  assert.ok(search.sources.length);
  const found = execute([
    'find',
    '--workspace',
    workspace,
    '--id',
    'lyra-fy2024',
    '--query',
    'Net income'
  ]);
  assert.equal(found.schemaVersion, 'financial-evidence-query@1');
  assert.ok(found.sources.some((source) => source.page === 2));
  const page = execute(['page', '--workspace', workspace, '--id', 'lyra-fy2024', '--number', '2']);
  assert.equal(page.page, 2);
  assert.match(page.text, /Net income/);
  assert.equal(page.readOutcome.citation, 'original-read');
  const verification = execute(
    ['verify', '--bundle', report.directory, '--expected-manifest', report.manifestSha256],
    { offline: true }
  );
  assert.equal(verification.verified, true);
  assert.equal(verification.metrics, 13);
  assert.equal(verification.networkRequests, 0);
  assert.equal(verification.parserInvocations, 0);
  const replay = execute(
    ['recompute', '--bundle', report.directory, '--out', join(root, 'recomputed')],
    { offline: true }
  );
  assert.equal(replay.manifestSha256, report.manifestSha256);
  for (const file of [
    'dataset.json',
    'charts.json',
    'trace.json',
    'report.md',
    'report.html',
    'manifest.json'
  ])
    assert.deepEqual(
      await readFile(join(replay.directory, file)),
      await readFile(join(report.directory, file))
    );
  const trace = execute(['trace', '--bundle', report.directory, '--id', 'orion-adjusted-growth'], {
    offline: true
  });
  assert.deepEqual(trace.root.operands, ['orion-adjusted-2024', 'orion-adjusted-2025']);
  assert.ok(trace.metrics.some((metric) => metric.id === 'orion-tax-2024'));
  assert.ok(trace.metrics.every((metric) => metric.originalSha256 && metric.evidence.length));
});

test('same dataset feeds report values, arithmetic and charts in prose order', async () => {
  const metrics = new Map(dataset.metrics.map((metric) => [metric.id, metric]));
  assert.equal(metrics.get('orion-revenue-2025').reportedValue, 1.2);
  assert.equal(metrics.get('orion-revenue-2025').value, 1200);
  assert.equal(metrics.get('orion-revenue-2025').normalization.factor, 1000);
  assert.equal(metrics.get('orion-adjusted-2024').value, 120);
  const revenue = dataset.comparisons.find((row) => row.id === 'orion-revenue-growth');
  assert.equal(revenue.calculation.inputs.current, metrics.get('orion-revenue-2025').value);
  assert.equal(revenue.difference, 200);
  assert.equal(revenue.growthPercent, 20);
  const allowed = charts.charts.filter((chart) => chart.status === 'available');
  assert.deepEqual(
    allowed.map((chart) => chart.id),
    ['orion-revenue', 'orion-reconciliation', 'lyra-revenue', 'lyra-income']
  );
  for (const chart of allowed) {
    assert.equal(chart.datasetSha256, dataset.sha256);
    assert.deepEqual(
      chart.spec.series[0].values,
      chart.metricIds.map((id) => metrics.get(id).value)
    );
    assert.equal(chart.receipt.data.rows.length, chart.metricIds.length);
  }
  const html = await readFile(join(report.directory, 'report.html'), 'utf8');
  assert.ok(
    html.indexOf('id="section-orion-revenue"') < html.indexOf('id="section-orion-reconciliation"')
  );
  assert.ok(
    html.indexOf('id="section-orion-reconciliation"') < html.indexOf('id="section-lyra-revenue"')
  );
  assert.match(html, /\.pdf#page=2/);
  assert.match(html, />1200</);
  const anchors = [...html.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(new Set(anchors).size, anchors.length, 'every HTML anchor is unique');
  for (const match of html.matchAll(/href="#([^"]+)"/g))
    assert.ok(anchors.includes(match[1]), 'broken operand link: ' + match[1]);
  for (const metric of dataset.metrics)
    assert.ok(anchors.includes('metric-' + metric.id), 'supporting operand missing: ' + metric.id);
});

test('cross-page headers remain in trace; scan and missing values never acquire fabricated numbers', () => {
  const cross = dataset.metrics.find((metric) => metric.id === 'lyra-income-2024');
  assert.equal(cross.selection.page, 2);
  assert.deepEqual(
    cross.evidence.map((ref) => ref.page),
    [1, 2]
  );
  assert.equal(cross.value, 60);
  const scan = dataset.metrics.find((metric) => metric.id === 'scan-revenue');
  assert.equal(scan.value, null);
  assert.equal(scan.missing, 'no-text-layer');
  assert.equal(scan.selection.pages[0].readOutcome.citation, 'link-only');
  assert.equal(dataset.metrics.find((metric) => metric.id === 'lyra-income-2025').value, null);
  const missing = dataset.comparisons.find((row) => row.id === 'lyra-income-gap');
  assert.equal(missing.status, 'not-comparable');
  assert.equal(missing.calculation, null);
  assert.equal(missing.difference, null);
  assert.equal(charts.charts.find((chart) => chart.id === 'scanned-source').status, 'unavailable');
});

test('accounting basis mismatch blocks comparison while explicitly evidenced reconciliation can compare', () => {
  const mismatch = dataset.comparisons.find((row) => row.id === 'orion-basis-mismatch');
  assert.equal(mismatch.status, 'not-comparable');
  assert.deepEqual(mismatch.reasons, ['basis-mismatch']);
  assert.equal(mismatch.growthPercent, null);
  const adjusted = dataset.comparisons.find((row) => row.id === 'orion-adjusted-growth');
  assert.equal(adjusted.status, 'comparable');
  assert.equal(adjusted.difference, 30);
  assert.equal(adjusted.growthPercent, 25);
});

test('repeat import and repeat lock preserve original bytes; conflicting IDs and report overwrite fail', async () => {
  const again = execute([
    'import',
    '--workspace',
    workspace,
    '--catalog',
    catalogPath,
    '--id',
    'orion-fy2024',
    '--pdf',
    join(fixture, 'orion-fy2024.pdf')
  ]);
  assert.equal(again.reused, true);
  const repeated = execute(['lock', '--workspace', workspace, '--plan', planPath]);
  assert.deepEqual(repeated, lock);
  assert.equal(
    execute(
      [
        'import',
        '--workspace',
        workspace,
        '--catalog',
        catalogPath,
        '--id',
        'orion-fy2024',
        '--pdf',
        join(fixture, 'lyra-fy2024.pdf')
      ],
      { expected: 1 }
    ).code,
    'FINANCIAL_DISCLOSURE_ID_REUSED'
  );
  assert.equal(
    execute(
      ['report', '--workspace', workspace, '--lock', lock.lockSha256, '--out', report.directory],
      { expected: 1 }
    ).code,
    'EEXIST'
  );
  assert.equal(
    (await verifyFinancialReport({ directory: report.directory })).manifestSha256,
    report.manifestSha256
  );
});

test('numeric changes in a report are rejected even when the outer file checksum is refreshed', async () => {
  const altered = join(root, 'altered-report');
  await cp(report.directory, altered, { recursive: true });
  const path = join(altered, 'dataset.json'),
    changed = await readJson(path);
  changed.metrics[0].value = 999999;
  await writeFile(path, jsonBytes(changed));
  const manifest = await readJson(join(altered, 'manifest.json')),
    data = await readFile(path);
  manifest.files['dataset.json'] = {
    bytes: data.length,
    sha256: createHash('sha256').update(data).digest('hex')
  };
  const { checksum, ...payload } = manifest;
  manifest.checksum = digest(payload);
  await writeFile(join(altered, 'manifest.json'), jsonBytes(manifest));
  assert.equal(
    execute(['verify', '--bundle', altered], { expected: 1, offline: true }).code,
    'FINANCIAL_RECOMPUTATION_CHANGED'
  );
});

test('untrusted bundle manifests cannot cause unbounded evidence allocation', async () => {
  const altered = join(root, 'oversized-manifest');
  await cp(report.directory, altered, { recursive: true });
  const manifest = await readJson(join(altered, 'manifest.json'));
  for (const entry of Object.values(manifest.files)) entry.bytes = 16 * 1024 * 1024;
  const { checksum, ...payload } = manifest;
  manifest.checksum = digest(payload);
  await writeFile(join(altered, 'manifest.json'), jsonBytes(manifest));
  assert.equal(
    execute(['verify', '--bundle', altered], { expected: 1, offline: true }).code,
    'FINANCIAL_BUNDLE_LIMIT'
  );
});

test('original PDF, page evidence and expected lock roots are verified before offline replay', async () => {
  const altered = join(root, 'altered-original');
  await cp(report.directory, altered, { recursive: true });
  const original = dataset.disclosures[0].originalSha256;
  await writeFile(
    join(altered, 'evidence', 'objects', original + '.pdf'),
    Buffer.from('%PDF-tampered')
  );
  assert.equal(
    execute(['verify', '--bundle', altered], { expected: 1, offline: true }).code,
    'FINANCIAL_BUNDLE_CHANGED'
  );
  assert.equal(
    execute(['verify', '--bundle', report.directory, '--expected-manifest', '0'.repeat(64)], {
      expected: 1,
      offline: true
    }).code,
    'FINANCIAL_EXPECTED_MANIFEST_CHANGED'
  );
  const whitespace = join(root, 'changed-manifest-bytes');
  await cp(report.directory, whitespace, { recursive: true });
  const manifest = await readJson(join(whitespace, 'manifest.json'));
  await writeFile(join(whitespace, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  assert.equal(
    execute(['verify', '--bundle', whitespace], { expected: 1, offline: true }).code,
    'FINANCIAL_BUNDLE_CHANGED'
  );
});

test('invalid value selectors and invented numeric arguments are refused before report creation', async () => {
  const sources = new Map();
  for (const id of plan.disclosures)
    sources.set(id, await loadFinancialDisclosure({ directory: workspace, id }));
  const bad = structuredClone(plan);
  bad.metrics[0].value = 123;
  assert.throws(() => compileFinancialDataset(bad, sources), { code: 'FINANCIAL_INVALID_FIELDS' });
  const out = structuredClone(plan);
  out.metrics[0].selector.line = 999;
  assert.throws(() => compileFinancialDataset(out, sources), { code: 'FINANCIAL_SELECTOR_RANGE' });
  const foreign = structuredClone(plan);
  foreign.metrics[0].interpretation.normalizedUnit = 'CNY million';
  assert.throws(() => compileFinancialDataset(foreign, sources), {
    code: 'FINANCIAL_UNIT_OR_BASIS'
  });
  const noContext = structuredClone(plan);
  noContext.metrics[0].interpretation.evidence = [
    { disclosureId: 'orion-fy2024', page: 1, fromLine: 1, toLine: 2 }
  ];
  assert.throws(() => compileFinancialDataset(noContext, sources), {
    code: 'FINANCIAL_VALUE_CONTEXT_REQUIRED'
  });
  const fakeMissing = structuredClone(plan);
  fakeMissing.metrics[0].selector = { kind: 'missing', reason: 'no-text-layer', pages: [1] };
  assert.throws(() => compileFinancialDataset(fakeMissing, sources), {
    code: 'FINANCIAL_MISSING_REASON'
  });
  const ambiguousTrace = structuredClone(plan);
  ambiguousTrace.comparisons[0].id = ambiguousTrace.metrics[0].id;
  assert.throws(() => compileFinancialDataset(ambiguousTrace, sources), {
    code: 'FINANCIAL_DUPLICATE_COMPARISON'
  });
});

test('zero baseline and different reporting windows preserve amounts while withholding unsupported growth', async () => {
  const sources = new Map();
  for (const id of plan.disclosures)
    sources.set(id, await loadFinancialDisclosure({ directory: workspace, id }));
  const different = structuredClone(plan);
  different.metrics[0].interpretation.period.kind = 'quarter';
  const result = compileFinancialDataset(different, sources);
  const comparison = result.comparisons.find((row) => row.id === 'orion-revenue-growth');
  assert.equal(comparison.growthPercent, null);
  assert.ok(comparison.reasons.includes('period-kind-mismatch'));
  const zero = structuredClone(plan);
  zero.adjustments.push({
    id: 'zero-baseline',
    label: 'Zero baseline',
    sourceMetricId: 'orion-income-2024',
    adjustmentMetricIds: ['orion-income-2024'],
    operation: 'subtract',
    targetBasis: 'US-GAAP',
    targetMeasurementBasis: 'reported',
    explanation: 'Synthetic arithmetic zero boundary.',
    evidence: [{ disclosureId: 'orion-fy2024', page: 1, fromLine: 1, toLine: 12 }]
  });
  zero.comparisons.push({
    id: 'zero-growth',
    label: 'Zero boundary',
    baselineMetricId: 'zero-baseline',
    currentMetricId: 'orion-income-2025'
  });
  const z = compileFinancialDataset(zero, sources).comparisons.find(
    (row) => row.id === 'zero-growth'
  );
  assert.equal(z.status, 'comparable');
  assert.equal(z.difference, 120);
  assert.equal(z.growthPercent, null);
  assert.deepEqual(z.warnings, [
    'zero-baseline-growth-unavailable',
    'reported-period-durations-differ'
  ]);
});

test('numeric parsing preserves negatives, fractions, zero and explicit missing values', () => {
  assert.equal(parseFinancialNumber('(1,234.50)'), -1234.5);
  assert.equal(parseFinancialNumber('0'), 0);
  assert.equal(parseFinancialNumber('75.5%'), 75.5);
  assert.equal(parseFinancialNumber('--'), null);
  for (const text of ['1,23', '1.2.3', '2024-09-28', 'Infinity', 'USD 12'])
    assert.throws(() => parseFinancialNumber(text));
});

test('explicit glyph spans recover a whole amount while refusing truncated digit ranges', async () => {
  const id = 'glyph-amount',
    glyphPdf = join(root, 'glyph-amount.pdf');
  await writeFile(
    glyphPdf,
    pdf([
      [740, [30, 'Glyph sample; USD million; FY2025; US-GAAP']],
      [710, [30, 'Revenue'], ...[...'$1,234'].map((char, index) => [250 + index * 9, char])],
      [680, [30, 'End of row']]
    ])
  );
  const descriptor = {
    ...syntheticCatalog.disclosures[0],
    id,
    company: 'Glyph Synthetic',
    period: { label: 'FY2025', kind: 'annual', start: '2025-01-01', end: '2025-12-31' }
  };
  const glyphCatalog = join(root, 'glyph-catalog.json');
  await writeFile(
    glyphCatalog,
    JSON.stringify({ schemaVersion: 'financial-disclosure-catalog@1', disclosures: [descriptor] })
  );
  execute([
    'import',
    '--workspace',
    workspace,
    '--catalog',
    glyphCatalog,
    '--id',
    id,
    '--pdf',
    glyphPdf
  ]);
  const source = await loadFinancialDisclosure({ directory: workspace, id }),
    page = await readFinancialPage({ directory: workspace, id, page: 1 });
  const first = page.lines.find((row) => row.text === '$').line;
  const metric = {
    id: 'glyph-revenue',
    label: 'Revenue',
    concept: 'revenue',
    disclosureId: id,
    selector: { kind: 'glyph-span', page: 1, fromLine: first, toLine: first + 5 },
    interpretation: {
      unit: 'USD million',
      normalizedUnit: 'USD million',
      basis: 'US-GAAP',
      scope: 'consolidated',
      measurementBasis: 'reported',
      period: descriptor.period,
      evidence: [{ disclosureId: id, page: 1, fromLine: 1, toLine: page.lines.length }]
    }
  };
  const selected = {
    schemaVersion: 'financial-report-plan@1',
    id: 'glyph',
    title: 'Glyph amount',
    disclosures: [id],
    sourcePins: { [id]: source.record.originalSha256 },
    metrics: [metric],
    adjustments: [],
    comparisons: [],
    sections: [
      {
        id: 'revenue',
        title: 'Revenue',
        metricIds: ['glyph-revenue'],
        comparisonIds: [],
        chart: true
      }
    ]
  };
  const sources = new Map([[id, source]]),
    result = compileFinancialDataset(selected, sources);
  assert.equal(result.metrics[0].value, 1234);
  assert.equal(result.metrics[0].selection.raw, '$1,234');
  const partial = structuredClone(selected);
  partial.metrics[0].selector.toLine--;
  assert.throws(() => compileFinancialDataset(partial, sources), {
    code: 'FINANCIAL_GLYPH_BOUNDARY'
  });
  const changed = structuredClone(selected);
  changed.sourcePins[id] = '0'.repeat(64);
  assert.throws(() => compileFinancialDataset(changed, sources), {
    code: 'FINANCIAL_SOURCE_PIN_CHANGED'
  });
});

test('retained originals bind their explicit transport receipt and never substitute a changed source', async () => {
  const id = 'retained-fixture',
    path = join(fixture, 'orion-fy2024.pdf'),
    original = await readFile(path);
  const descriptor = {
    ...syntheticCatalog.disclosures[0],
    id,
    license: 'official-reference-only',
    announcementUrl: 'https://example.com/fixture-disclosure',
    pdfUrl: 'https://example.com/fixture.pdf'
  };
  const retainedCatalog = join(root, 'retained-catalog.json'),
    receiptPath = join(root, 'transport-receipt.json');
  await writeFile(
    retainedCatalog,
    JSON.stringify({ schemaVersion: 'financial-disclosure-catalog@1', disclosures: [descriptor] })
  );
  const receipt = {
    schemaVersion: 'retained-public-pdf@1',
    requestedUrl: descriptor.pdfUrl,
    finalUrl: descriptor.pdfUrl,
    retrievedAt: '2026-01-01T00:00:00Z',
    originalSha256: createHash('sha256').update(original).digest('hex'),
    originalBytes: original.length,
    transport: 'Synthetic retained-original fixture; no network or real disclosure'
  };
  await writeFile(receiptPath, JSON.stringify({ ...receipt, originalSha256: '0'.repeat(64) }));
  const args = [
    'import-retained',
    '--workspace',
    workspace,
    '--catalog',
    retainedCatalog,
    '--id',
    id,
    '--pdf',
    path,
    '--receipt',
    receiptPath
  ];
  assert.equal(execute(args, { expected: 1 }).code, 'FINANCIAL_ORIGINAL_CHANGED');
  await writeFile(
    receiptPath,
    JSON.stringify({ ...receipt, finalUrl: 'https://example.com/another.pdf' })
  );
  assert.equal(execute(args, { expected: 1 }).code, 'FINANCIAL_RETAINED_RECEIPT');
  await writeFile(receiptPath, JSON.stringify(receipt));
  const first = execute(args);
  assert.equal(first.originalSha256, receipt.originalSha256);
  assert.equal(execute(args).reused, true);
  const source = await loadFinancialDisclosure({ directory: workspace, id });
  assert.equal(source.record.origin.kind, 'operator-retained-public-pdf');
  assert.deepEqual(source.record.origin.receipt, receipt);
});

test('CLI rejects unknown options and evidence lookup does not silently select another page', () => {
  assert.equal(
    execute(['verify', '--bundle', report.directory, '--retry', 'true'], { expected: 1 }).code,
    'FINANCIAL_CLI_ARGUMENT'
  );
  assert.equal(
    execute(['page', '--workspace', workspace, '--id', 'lyra-fy2024', '--number', '3'], {
      expected: 1
    }).code,
    'FINANCIAL_PAGE_NOT_FOUND'
  );
  assert.equal(
    execute(['trace', '--bundle', report.directory, '--id', 'unknown'], {
      expected: 1,
      offline: true
    }).code,
    'FINANCIAL_TRACE_NOT_FOUND'
  );
});

test('financial numeric contract keeps exact errors, unit proof, and absence separate from zero', async () => {
  const { applyFinancialAdjustment, financialScale, normalizeFinancialNumber } =
    await import('../src/finance/report/financial-numbers.mts');
  assert.equal(financialScale('CNY 100 million', 'CNY million'), 100);
  assert.equal(financialScale('HKD million', 'USD million'), null);
  assert.equal(financialScale('USD/share', 'USD'), null);
  assert.equal(financialScale('count', 'thousand shares'), null);
  assert.equal(normalizeFinancialNumber(0, 100), 0);
  assert.equal(normalizeFinancialNumber(null, 100), null);
  assert.throws(() => parseFinancialNumber('1,23'), {
    code: 'FINANCIAL_NUMBER_INVALID',
    message: 'FINANCIAL_NUMBER_INVALID'
  });
  for (const call of [
    () => parseFinancialNumber('1,000,000,000,000,001'),
    () => normalizeFinancialNumber(1e15, 2),
    () => applyFinancialAdjustment('add', 1e15, [1])
  ])
    assert.throws(call, { code: 'FINANCIAL_NUMBER_LIMIT', message: 'FINANCIAL_NUMBER_LIMIT' });
  assert.deepEqual(applyFinancialAdjustment('divide', 8, [null]), {
    value: null,
    missing: 'adjustment-input-missing'
  });
  assert.deepEqual(applyFinancialAdjustment('divide', 8, [0]), {
    value: null,
    missing: 'invalid-adjustment-divisor'
  });
  assert.deepEqual(applyFinancialAdjustment('divide', 8, [2]), { value: 4, missing: null });
});

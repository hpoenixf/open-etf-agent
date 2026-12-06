import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile, readdir, rm, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { syntheticCatalog } from '../scripts/financial-report-demo.mjs';
import { loadFinancialDisclosure } from '../src/finance/report/financial-report-evidence.mjs';

const cli = fileURLToPath(new URL('../src/financial-report-cli.mjs', import.meta.url));
const network = fileURLToPath(new URL('./fixtures/financial-report-network.mjs', import.meta.url));
const guard = fileURLToPath(
  new URL('../scripts/financial-report-offline-guard.mjs', import.meta.url)
);
const fixtures = fileURLToPath(new URL('../fixtures/financial-report/', import.meta.url));
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const catalog = {
  schemaVersion: 'financial-disclosure-catalog@1',
  disclosures: syntheticCatalog.disclosures
    .filter((source) => ['orion-fy2024', 'orion-fy2025'].includes(source.id))
    .map((source) => ({
      ...source,
      title: source.title + ' — synthetic approved-transport test only',
      license: 'official-reference-only',
      announcementUrl: 'https://example.com/' + source.id,
      pdfUrl: 'https://example.com/' + source.id + '.pdf'
    }))
};

async function setup(t) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'financial-acquire-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = join(root, 'workspace'),
    catalogPath = join(root, 'catalog.json');
  await writeFile(catalogPath, JSON.stringify(catalog));
  let count = 0;
  const execute = async (args, { expected = 0, mode, offline = false } = {}) => {
    const networkReceipt = join(root, 'network-' + ++count + '.json');
    const result = spawnSync(
      process.execPath,
      [
        ...(mode ? ['--import', network] : []),
        ...(offline ? ['--import', guard] : []),
        cli,
        ...args
      ],
      {
        encoding: 'utf8',
        timeout: 30000,
        env: {
          ...process.env,
          NODE_OPTIONS: '',
          TZ: 'UTC',
          ...(mode
            ? {
                FINANCIAL_TEST_NETWORK: mode,
                FINANCIAL_TEST_NETWORK_RECEIPT: networkReceipt,
                HTTPS_PROXY: 'http://proxy.example:8080',
                https_proxy: '',
                NO_PROXY: '',
                no_proxy: '',
                NODE_USE_ENV_PROXY: '1'
              }
            : {})
        }
      }
    );
    assert.equal(result.status, expected, result.stderr || result.error?.message || result.stdout);
    const text = expected === 0 ? result.stdout : result.stderr.trim().split('\n').at(-1);
    const output = JSON.parse(text);
    return { output, network: mode ? JSON.parse(await readFile(networkReceipt, 'utf8')) : null };
  };
  await execute(['init', '--workspace', workspace]);
  return { root, workspace, catalogPath, execute };
}

async function members(directory, prefix = '') {
  const list = [];
  for (const entry of await readdir(join(directory, prefix), { withFileTypes: true })) {
    const path = join(prefix, entry.name);
    if (entry.isDirectory()) list.push(...(await members(directory, path)));
    else list.push(path);
  }
  return list.sort();
}

test('approved acquire CLI carries direct and platform-pinned PDF bytes into one offline report', async (t) => {
  const { root, workspace, catalogPath, execute } = await setup(t),
    pages = [],
    sourcePins = {};
  const profiles = ['system-direct@1', 'platform-doh-pinned@1'];
  for (const [index, disclosure] of catalog.disclosures.entries()) {
    const args = [
      'acquire',
      '--workspace',
      workspace,
      '--catalog',
      catalogPath,
      '--id',
      disclosure.id,
      '--network-profile',
      profiles[index]
    ];
    const first = await execute(args, { mode: 'success' }),
      expectedCount = index === 0 ? 2 : 4;
    assert.equal(first.network.liveNetwork, false);
    assert.equal(first.network.calls.length, expectedCount);
    const get = first.network.calls.at(-1);
    assert.equal(get.accept, 'application/pdf');
    assert.equal(get.servername, 'example.com');
    assert.equal(get.rejectUnauthorized, true);
    if (index === 0)
      assert.deepEqual(get.pinnedAddresses, [{ address: '93.184.216.34', family: 4 }]);
    else {
      assert.equal(first.network.lookups.length, 0);
      assert.equal(get.host, 'example.com');
    }
    const original = await readFile(join(fixtures, disclosure.id + '.pdf'));
    sourcePins[disclosure.id] = hash(original);
    assert.equal(first.output.originalSha256, sourcePins[disclosure.id]);
    const source = await loadFinancialDisclosure({ directory: workspace, id: disclosure.id });
    assert.deepEqual(source.original, original);
    assert.equal(source.record.origin.kind, 'approved-web-pdf');
    assert.equal(source.record.origin.networkProfile, profiles[index]);
    assert.equal(source.record.origin.requestCount, expectedCount);
    assert.equal(source.record.origin.requestedUrl, disclosure.pdfUrl);
    assert.equal(source.record.origin.finalUrl, disclosure.pdfUrl);
    const read = await execute([
      'page',
      '--workspace',
      workspace,
      '--id',
      disclosure.id,
      '--number',
      '1'
    ]);
    assert.equal(read.output.originalSha256, sourcePins[disclosure.id]);
    assert.equal(read.output.readOutcome.citation, 'original-read');
    assert.equal(read.output.sha256, hash(read.output.text));
    pages.push(read.output);
    const repeat = await execute(args, { mode: 'success' });
    assert.equal(repeat.output.reused, true);
    assert.equal(repeat.output.recordSha256, first.output.recordSha256);
    assert.equal(repeat.network.calls.length, 0);
    assert.equal(repeat.network.lookups.length, 0);
  }
  const metrics = catalog.disclosures.map((source, index) => {
    const page = pages[index],
      at = page.lines.findIndex((line) => line.text === 'Revenue');
    assert.ok(at >= 0 && page.lines[at + 1]);
    return {
      id: 'revenue-' + source.period.label,
      label: 'Revenue',
      concept: 'revenue',
      disclosureId: source.id,
      selector: { kind: 'line-token', page: 1, line: page.lines[at + 1].line, token: 1 },
      interpretation: {
        unit: index === 0 ? 'USD million' : 'USD billion',
        normalizedUnit: 'USD million',
        basis: 'US-GAAP',
        scope: 'consolidated',
        measurementBasis: 'reported',
        period: source.period,
        evidence: [{ disclosureId: source.id, page: 1, fromLine: 1, toLine: page.lines.length }]
      }
    };
  });
  const plan = {
    schemaVersion: 'financial-report-plan@1',
    id: 'acquired-periods',
    title: 'Synthetic acquired financial periods',
    disclosures: catalog.disclosures.map((source) => source.id),
    sourcePins,
    metrics,
    adjustments: [],
    comparisons: [
      {
        id: 'growth',
        label: 'Revenue growth',
        baselineMetricId: metrics[0].id,
        currentMetricId: metrics[1].id
      }
    ],
    sections: [
      {
        id: 'revenue',
        title: 'Evidence-backed revenue',
        metricIds: metrics.map((metric) => metric.id),
        comparisonIds: ['growth'],
        chart: true
      }
    ]
  };
  const planPath = join(root, 'plan.json');
  await writeFile(planPath, JSON.stringify(plan));
  const { output: lock } = await execute(['lock', '--workspace', workspace, '--plan', planPath]);
  const { output: report } = await execute([
    'report',
    '--workspace',
    workspace,
    '--lock',
    lock.lockSha256,
    '--out',
    join(root, 'report')
  ]);
  const dataset = JSON.parse(await readFile(join(report.directory, 'dataset.json')));
  const charts = JSON.parse(await readFile(join(report.directory, 'charts.json')));
  assert.deepEqual(
    dataset.metrics.map((metric) => metric.value),
    [1000, 1200]
  );
  assert.equal(dataset.comparisons[0].difference, 200);
  assert.equal(dataset.comparisons[0].growthPercent, 20);
  assert.equal(charts.charts[0].status, 'available');
  assert.equal(charts.charts[0].datasetSha256, dataset.sha256);
  assert.deepEqual(
    charts.charts[0].spec.series[0].values,
    dataset.metrics.map((metric) => metric.value)
  );
  assert.deepEqual(
    charts.charts[0].receipt.data.rows.map((row) => row.value),
    dataset.metrics.map((metric) => metric.value)
  );
  assert.match(charts.charts[0].receipt.receiptId, /^chart-evidence:sha256:[a-f0-9]{64}$/);
  const { output: verified } = await execute(
    ['verify', '--bundle', report.directory, '--expected-manifest', report.manifestSha256],
    { offline: true }
  );
  assert.equal(verified.verified, true);
  assert.equal(verified.networkRequests, 0);
  assert.equal(verified.parserInvocations, 0);
  const { output: recomputed } = await execute(
    ['recompute', '--bundle', report.directory, '--out', join(root, 'recomputed')],
    { offline: true }
  );
  assert.equal(recomputed.manifestSha256, report.manifestSha256);
  const originalMembers = await members(report.directory);
  assert.deepEqual(await members(recomputed.directory), originalMembers);
  for (const member of originalMembers)
    assert.deepEqual(
      await readFile(join(recomputed.directory, member)),
      await readFile(join(report.directory, member))
    );
  const { output: trace } = await execute(
    ['trace', '--bundle', report.directory, '--id', 'growth'],
    { offline: true }
  );
  assert.equal(trace.metrics.length, 2);
  assert.ok(
    trace.metrics.every((metric) => metric.originalSha256 === sourcePins[metric.disclosureId])
  );
  t.diagnostic(
    JSON.stringify({
      scope: 'synthetic network; real approved transport/parser/CLI',
      profiles,
      sourcePins,
      datasetSha256: dataset.sha256,
      manifestSha256: report.manifestSha256,
      membersIdentical: originalMembers.length,
      chartReceiptId: charts.charts[0].receipt.receiptId
    })
  );
});

test('acquire CLI refuses policy denial, unapproved redirect and interrupted bytes without sealing evidence', async (t) => {
  for (const [mode, code, count] of [
    ['robots-denied', 'WEB_ROBOTS_DISALLOWED', 1],
    ['redirect', 'WEB_REDIRECT_NOT_ADMITTED', 2],
    ['interrupted', 'WEB_HTTP_INTERRUPTED', 2]
  ]) {
    const { workspace, catalogPath, execute } = await setup(t);
    const { output, network } = await execute(
      ['acquire', '--workspace', workspace, '--catalog', catalogPath, '--id', 'orion-fy2024'],
      { mode, expected: 1 }
    );
    assert.equal(output.code, code);
    assert.equal(network.calls.length, count);
    assert.ok(network.calls.every((call) => call.url.startsWith('https://example.com/')));
    const { output: listed } = await execute(['list', '--workspace', workspace]);
    assert.equal(listed.disclosures.length, 0);
    assert.deepEqual(await readdir(join(workspace, 'disclosures')), []);
    assert.deepEqual(await readdir(join(workspace, 'objects')), []);
  }
});

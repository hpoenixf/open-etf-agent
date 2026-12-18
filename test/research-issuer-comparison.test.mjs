import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { sha256 } from '../src/artifacts/source.mts';
import { compareEtfSnapshots } from '../src/finance/etf-compare.mts';
import { compareIssuerPages } from '../src/finance/issuer-evidence.mts';
import { workResearchTask } from '../src/research-project/project.mts';
import { loadProjectSources } from '../src/research-project/sources.mts';

const exec = promisify(execFile);
async function cli(...args) {
  const { stdout } = await exec(process.execPath, ['src/research-cli.mjs', ...args], {
    timeout: 30000,
    maxBuffer: 4194304
  });
  return JSON.parse(stdout);
}
const files = 'fixtures/etf-compare/issuer-pair.json',
  question = 'fixtures/etf-compare/issuer-question.txt';
const pair = await Promise.all(
  JSON.parse(await readFile(files, 'utf8')).map(async (path) =>
    JSON.parse(await readFile(path, 'utf8'))
  )
);
const start = '2026-10-01',
  end = '2026-10-30';

function issued(doc) {
  const text = typeof doc === 'string' ? doc : JSON.stringify(doc) + '\n';
  const digest = sha256(text);
  return {
    documentId: 'text:' + digest,
    name: 'issuer.txt',
    version: 'utf8-pages-v1:' + digest,
    page: 1,
    sourceId: 'text:' + digest + '@utf8-pages-v1:' + digest + ':p1',
    sha256: digest,
    text,
    mediaType: 'text/plain; charset=utf-8'
  };
}

test('issuer comparison keeps exact date, coverage and units; stale data never fills a missing endpoint', () => {
  const sources = pair.map(issued);
  const report = compareIssuerPages(sources, start, end);
  assert.deepEqual(
    report.comparison,
    compareEtfSnapshots(pair[0].snapshot, pair[1].snapshot, { start, end })
  );
  assert.equal(report.comparison.fees.value, 20 - 35);
  assert.equal(report.comparison.holdings.value, Math.min(6000, 5500));
  assert.equal(report.comparison.returns.difference, 0.03);
  assert.deepEqual(report.comparison.sectors.missing, ['right.sectors']);
  assert.match(report.text, /difference -15 bps/);
  assert.match(report.text, /Holdings overlap: 5500 bps/);
  assert.match(report.text, /Missing: right.sectors/);
  assert.match(report.text, /no live prices/);
  const weekend = compareIssuerPages(sources, start, '2026-10-31');
  assert.deepEqual(
    weekend.citations.map((s) => s.freshness),
    ['stale', 'stale']
  );
  assert.match(weekend.text, /2026-10-30 \(stale; not carried forward\)/);
  assert.equal(weekend.comparison.returns.status, 'missing');
  assert.doesNotMatch(weekend.text, /difference 0\.03/);
  const different = structuredClone(pair);
  different[1].snapshot.feeBasis = 'annual-management-fee';
  assert.match(
    compareIssuerPages(different.map(issued), start, end).text,
    /Not comparable: fee-basis-mismatch/
  );
  const reversed = compareIssuerPages(sources.toReversed(), start, end);
  assert.equal(reversed.comparison.fees.value, 15);
  assert.equal(reversed.citations[0].sourceId, sources[1].sourceId);
});

test('comparison refuses future, mixed, malformed, duplicate or incomplete issuer documents', () => {
  const sources = pair.map(issued);
  assert.throws(() => compareIssuerPages([{ ...sources[0], page: 2 }, sources[1]], start, end), {
    code: 'ETF_ORIGINAL_PAGE_REQUIRED'
  });
  const bad = (change) =>
    compareIssuerPages([sources[0], issued({ ...pair[1], ...change })], start, end);
  assert.throws(() => bad({ retrievedAt: '2026-10-31T00:00:00.000Z' }), {
    code: 'ETF_SOURCE_AFTER_CUTOFF'
  });
  assert.throws(() => bad({ retrievedAt: '2026-02-30T12:00:00.000Z' }), {
    code: 'ETF_INVALID_ISSUER_SHEET'
  });
  assert.throws(() => bad({ origin: 'https://person:account@beta.example/' }), {
    code: 'ETF_INVALID_ISSUER_SHEET'
  });
  assert.throws(() => bad({ synthetic: false }), { code: 'ETF_DISTINCT_PAIR_REQUIRED' });
  assert.throws(() => bad({ origin: pair[0].origin }), { code: 'ETF_DISTINCT_PAIR_REQUIRED' });
  assert.throws(() => bad({ snapshot: { ...pair[1].snapshot, feeBps: 0.35 } }), {
    code: 'ETF_INVALID_SNAPSHOT_OR_WINDOW'
  });
  assert.throws(() => compareIssuerPages(sources.slice(0, 1), start, end), {
    code: 'ETF_TWO_ISSUER_PAGES_REQUIRED'
  });
  assert.throws(
    () =>
      compareIssuerPages(
        [sources[0], issued('{"synthetic":true,' + JSON.stringify(pair[1]).slice(1))],
        start,
        end
      ),
    { code: 'ETF_INVALID_ISSUER_SHEET' }
  );
  assert.throws(() => compareIssuerPages(sources, end, start), { code: 'ETF_SOURCE_AFTER_CUTOFF' });
});

test('public source import → ordinary Run → immutable ETF report and cold CLI read keep original citation targets', async (t) => {
  await mkdir('test-output', { recursive: true });
  const folder = await mkdtemp(resolve('test-output/issuer-'));
  const projectDir = join(folder, 'project');
  t.after(() => rm(folder, { recursive: true, force: true }));
  const config = join(folder, 'config.json'),
    location = ['--project', projectDir];
  await writeFile(
    config,
    JSON.stringify({
      schemaVersion: 'research-project@1',
      gateway: { mode: 'fixture', provider: 'test', protocol: 'fixture@1', model: 'fixture' },
      capabilities: ['report']
    })
  );
  await cli('project', 'init', ...location, '--config', config);
  const { manifestSha256 } = await cli('source', 'import', ...location, '--files', files);
  const { catalog } = await loadProjectSources({ projectDir, manifestSha256 });
  const docIds = pair.map((doc) => 'text:' + issued(doc).sha256);
  assert.deepEqual(catalog.documents.map((doc) => doc.id).sort(), docIds.toSorted());
  let calls = 0;
  async function ordinary(runId) {
    await cli(
      'run',
      'submit',
      ...location,
      '--run',
      runId,
      '--question',
      question,
      '--manifest',
      manifestSha256,
      '--report-delivery',
      'artifact-required@1'
    );
    const { run } = await workResearchTask({
      projectDir,
      runId,
      gateway: {
        mode: 'fixture',
        async next({ messages }) {
          calls++;
          const results = messages.filter((m) => m.role === 'tool').map((m) => m.result.value);
          const ids = results.filter((v) => v?.sourceId).map((v) => v.sourceId);
          const call = (id, name, args) => ({
            kind: 'calls',
            calls: [{ id, name, arguments: args }],
            usage: null
          });
          if (ids.length < 2)
            return call('read' + ids.length, 'read_page', {
              documentId: docIds[ids.length],
              page: 1
            });
          if (!results.some((v) => v?.path === 'report.md'))
            return call('save', 'save_report', {
              text: 'Synthetic issuer documents [1] [2]. Unsupported model claim: 9999 bps.',
              sourceIds: ids
            });
          return { kind: 'final', text: 'Report saved.', usage: null };
        }
      }
    });
    assert.equal(run.status, 'completed');
  }
  await ordinary('issuer');
  const runArgs = [...location, '--run', 'issuer'];
  const before = await cli('run', 'report', ...runArgs);
  const compare = () => cli('report', 'compare-etf', ...runArgs, '--start', start, '--as-of', end);
  const open = (digest, runId = 'issuer') =>
    cli('report', 'read-etf', ...location, '--run', runId, '--digest', digest);
  const [saved, concurrent] = await Promise.all([compare(), compare()]);
  assert.deepEqual(saved, concurrent);
  assert.equal(saved.reportSha256, before.report.sha256);
  assert.equal(saved.revisionId, before.receipt.revisionId);
  assert.deepEqual(
    saved.citations.map((c) => c.sourceId),
    before.revision.sources.map((s) => s.sourceId)
  );
  assert.deepEqual(
    saved.citations.map((c) => c.origin),
    pair.map((s) => s.origin)
  );
  assert.match(before.report.text, /9999 bps/);
  assert.doesNotMatch(saved.text, /9999 bps/);
  assert.equal(saved.comparison.fees.value, -15);
  assert.equal(saved.comparison.returns.difference, 0.03);
  assert.deepEqual(await open(saved.digest), saved);
  assert.deepEqual((await cli('run', 'report', ...runArgs)).report, before.report);
  assert.equal(calls, 4);
  await ordinary('another');
  await assert.rejects(open(saved.digest, 'another'), (e) =>
    e.stderr.includes('ETF_COMPARISON_CHANGED')
  );
  await assert.rejects(open('../bad-path'), (e) =>
    e.stderr.includes('ETF_INVALID_COMPARISON_DIGEST')
  );
  await writeFile(
    join(projectDir, 'issuer-comparisons', saved.digest + '.json'),
    JSON.stringify({ ...saved, text: 'edited' })
  );
  await assert.rejects(open(saved.digest), (e) => e.stderr.includes('ETF_COMPARISON_CHANGED'));
  await assert.rejects(compare(), (e) => e.stderr.includes('ETF_COMPARISON_CHANGED'));
  assert.equal(calls, 8);
});

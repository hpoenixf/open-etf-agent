import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { compareReports, renderComparison } from '../src/research-project/report-change.mts';
import { sourceChoice } from '../src/research-project/source-choice.mts';
import { counterReview } from '../src/research-project/counter-review.mts';
import {
  selection,
  reports,
  permit,
  samples,
  packet,
  reviewOptions,
  plan
} from '../fixtures/research-desk/demo.mjs';

function compare(fields) {
  return compareReports({
    ...selection,
    read: (key) => (key === selection.current ? { ...reports[1], ...fields } : reports[0])
  });
}
test('two published versions render a stable five bp change with both original locations', () => {
  const result = compare({});
  assert.equal(result.delta, -5);
  assert.equal(result.deltaUnit, 'bp');
  assert.equal(result.conclusion, 'changed');
  const html = renderComparison(result);
  assert.equal(html, renderComparison(compare({})));
  for (const id of ['prior', 'current']) {
    assert.ok(html.includes('href="#' + id + '"'));
    assert.ok(html.includes('<mark id="' + id + '">'));
  }
  for (const value of ['0.20%', '0.15%', '-5 bp']) assert.ok(html.includes(value));
  assert.ok(!renderComparison(compare({ text: '<script>\n<img onerror=bad>' })).includes('<img'));
});
test('rewritten prose cannot change a structured conclusion or imply resolution', () => {
  const fields = { value: 0.2, criterion: reports[0].criterion, text: 'new\nwords' };
  assert.equal(compare(fields).sourceOnly, true);
  assert.equal(compare({ ...fields, evidence: reports[0].evidence }).sourceOnly, false);
  assert.equal(compare({ criterion: null }).conclusion, 'review');
  for (const field of ['share', 'instrument', 'interval', 'unit', 'basis', 'indicator'])
    assert.equal(compare({ [field]: 'other' }).status, 'incomparable');
  assert.equal(compare({ value: null }).status, 'missing');
  assert.equal(compare({ evidence: null }).conclusion, undefined);
  assert.equal(compareReports({ ...selection, previous: null }).status, 'first');
  assert.equal(compare({ status: 'draft' }).status, 'unavailable');
  assert.equal(
    compare({ evidence: { ...reports[1].evidence, disclosed: '2026-08-01' } }).status,
    'unavailable'
  );
});
test('both grants are checked before reading or exposing either side', () => {
  let reads = 0;
  for (const r of reports) {
    const result = compareReports({
      ...selection,
      authorize: (key) => key !== r.version,
      read: () => reads++
    });
    assert.deepEqual(result, { status: 'unavailable' });
    assert.equal(renderComparison(result), '报告不可用');
  }
  assert.equal(reads, 0);
});
test('source decisions disclose dates and reasons without raw account or reference data', () => {
  const results = samples.map((s) => sourceChoice(s, permit));
  assert.deepEqual(
    results.map((s) => s.chosen),
    [null, 'backup', null, null, 'primary']
  );
  assert.deepEqual(
    results.map((s) => s.reason),
    ['timeout', 'timeout', 'conflict', 'stale', 'match']
  );
  assert.equal(results[2].difference, '0.02');
  assert.equal(results[2].sources[1].value, '1.22');
  assert.equal(results[2].judgment, 'paused');
  assert.equal(results[3].sources[0].observedOn, '2026-06-30');
  assert.equal(results[4].difference, '0.001');
  const data = structuredClone(samples[1]);
  data.backup.observation.source.reference = 'secret-account-key';
  data.primary.detail = 'secret-account-key';
  const saved = JSON.stringify(sourceChoice(data, permit));
  assert.ok(!saved.includes('secret-account-key'));
  assert.deepEqual(JSON.parse(saved), sourceChoice(JSON.parse(JSON.stringify(data)), permit));
  assert.equal(sourceChoice(data, () => null).chosen, null);
});
test('another day, market, currency, identity or NAV cannot fill a missing close', () => {
  for (const changes of [
    { metric: 'unit-nav', basis: 'per-share-unadjusted' },
    { metric: 'estimate' },
    { currency: 'USD' },
    { fund: { ...samples[1].query.fund, market: 'SZSE' } },
    { observedOn: '2026-06-29' },
    { disclosedOn: null },
    { source: { provider: 'archive', identityEvidence: 'request-only', reference: 'r' } }
  ]) {
    const input = structuredClone(samples[1]);
    Object.assign(input.backup.observation, changes);
    assert.equal(sourceChoice(input, permit).chosen, null);
  }
});
test('independent extractions are retained and adjudication binds each quote', async () => {
  const result = await counterReview(packet, reviewOptions);
  assert.equal(result.cost, 2);
  assert.equal(result.status, 'pending');
  assert.deepEqual(
    result.decisions.map((d) => d.reason),
    ['consistent', 'different-scope', 'conflict', 'insufficient', 'correction']
  );
  assert.equal(result.decisions.at(-1).decision, 'adopt');
  assert.equal(result.reviews[1].raw.findings[0].quote, packet.materials.at(-1).quote);
  const one = { ...packet, materials: packet.materials.slice(0, 1) };
  assert.deepEqual(
    (await counterReview(one, reviewOptions)).decisions.map((d) => d.decision),
    ['retain']
  );
});
test('disabled, unauthorized and over-budget checks make no calls, timeout remains incomplete', async () => {
  let calls = 0;
  const options = {
    ...reviewOptions,
    timeoutMs: 15,
    reviewers: [
      {
        name: 'slow',
        limit: 2,
        extract: async (docs) => {
          calls++;
          docs[0].quote = 'changed';
          return new Promise(() => {});
        }
      }
    ]
  };
  for (const [fields, status] of [
    [{ enabled: undefined }, 'disabled'],
    [{ authorize: () => false }, 'forbidden'],
    [{ remaining: 1 }, 'budget']
  ])
    assert.equal((await counterReview(packet, { ...options, ...fields })).status, status);
  assert.equal(calls, 0);
  const result = await counterReview(packet, options);
  assert.equal(result.status, 'incomplete');
  assert.equal(result.cost, null);
  assert.equal(result.reviews[0].status, 'timeout');
  assert.equal(result.packet.materials[0].quote, packet.materials[0].quote);
});
test('CLI compares only explicitly selected local files, previews and projects authorized sources', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'desk-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = [...reports, plan, samples[1]].map((r, i) => {
    const path = join(dir, i + '.json');
    writeFileSync(path, JSON.stringify(r));
    return path;
  });
  const cli = (...args) =>
    execFileSync(process.execPath, ['src/research-project/desk-cli.mts', ...args], {
      encoding: 'utf8'
    });
  assert.match(cli('compare', files[0], files[1]), /-5 bp/);
  assert.equal(JSON.parse(cli('preview', files[2])).items.length, 4);
  assert.equal(JSON.parse(cli('sources', files[3], '-', 'archive')).chosen, 'backup');
});
test('the source receipt separates observation lag from retrieval time and hides an old quote', () => {
  const example = structuredClone(samples[4]);
  Object.assign(example.backup.observation, {
    observedOn: '2026-06-29',
    retrievedAt: '2026-06-30T08:02:00.000Z'
  });
  const receipt = sourceChoice(example, permit);
  assert.equal(receipt.retrievalGapMs, 120000);
  assert.equal(receipt.sources[1].observationLagDays, 1);
  assert.equal(receipt.sources[1].mismatch, 'observation-date');
  assert.equal(receipt.sources[1].value, undefined);
  assert.equal(receipt.chosen, 'primary');
});

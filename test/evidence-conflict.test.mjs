import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { compareOriginalNumericEvidence } from '../src/artifacts/evidence-conflict.mts';
import { createResultStore } from '../src/artifacts/result-store.mts';
import { readCatalogPage, sha256 } from '../src/artifacts/source.mts';
import { importProjectSources } from '../src/research-project/sources.mts';

const row = (reportedValue, patch = {}) => ({
  schemaVersion: 'evidence-numeric-claim@1',
  subject: 'Synthetic issuer A',
  periodStart: '2026-01-01',
  periodEnd: '2026-03-31',
  metric: 'fund-net-assets',
  measurementBasis: 'consolidated period-end NAV',
  unit: 'million',
  currency: 'USD',
  asOf: '2026-03-31T20:00:00.000Z',
  marketContext: 'New York market close',
  reportedValue,
  ...patch
});

async function originals(t) {
  await mkdir('test-output', { recursive: true });
  const directory = await mkdtemp(resolve('test-output/evidence-conflict-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected network call'));
  const store = await createResultStore({ directory });
  let next = 0;
  async function add(value, note = '') {
    const line = typeof value === 'string' ? value : JSON.stringify(value);
    const text = 'Synthetic recorded original ' + ++next + '\r\n' + line + '\r\n' + note;
    const file = join(directory, 'record-' + next + '.txt');
    await writeFile(file, text);
    const bundle = await importProjectSources({ projectDir: directory, files: [file] });
    const documentId = bundle.catalog.documents[0].id;
    const source = readCatalogPage(bundle.catalog, { documentId, page: 1 });
    const item = await store.add(source);
    return {
      locator: { sourceId: source.sourceId, resultRef: item.resultRef, line: 2 },
      line,
      text,
      documentId,
      item
    };
  }
  const fresh = (allowedDocuments) =>
    createResultStore({ directory, readOnly: true, allowedDocuments });
  async function addVersion(version, value) {
    const documentId = 'synthetic-logical-original';
    const source = readCatalogPage(
      {
        schemaVersion: 'document-catalog@1',
        id: 'synthetic-version-catalog',
        documents: [
          {
            id: documentId,
            version,
            name: 'Synthetic logical original',
            pages: [JSON.stringify(value)]
          }
        ]
      },
      { documentId, page: 1 }
    );
    const { resultRef } = await store.add(source);
    return { sourceId: source.sourceId, resultRef, line: 1 };
  }
  return { directory, add, fresh, fetch, addVersion };
}

test('cold comparison preserves both original locators, exact decimal citations and record digests', async (t) => {
  const f = await originals(t);
  const a = await f.add(row('9007199254740992.00'));
  const b = await f.add(row('9007199254740993.0'), 'Model note: this supersedes the prior claim.');
  const indexBefore = await readFile(join(f.directory, 'content-index.json'));
  const owner = await f.fresh([a.documentId, b.documentId]);
  const result = await compareOriginalNumericEvidence(owner, a.locator, b.locator);
  assert.equal(result.schemaVersion, 'evidence-comparison@1');
  assert.equal(result.status, 'unresolved-conflict');
  assert.equal(result.resolution, 'no-verified-official-revision');
  assert.deepEqual(
    result.observations.map((o) => o.claim.reportedValue),
    ['9007199254740992.00', '9007199254740993.0']
  );
  assert.deepEqual(
    result.observations.map((o) => o.cite),
    [a, b].map((x) => ({
      sourceId: x.locator.sourceId,
      resultRef: x.locator.resultRef,
      documentId: x.documentId,
      sourceVersion: x.item.version,
      page: 1,
      line: 2,
      pageSha256: sha256(x.text),
      lineSha256: sha256(x.line),
      resultRecordSha256: x.item.recordSha256,
      originalSha256: null
    }))
  );
  assert.deepEqual(await readFile(join(f.directory, 'content-index.json')), indexBefore);
  assert.equal(f.fetch.mock.callCount(), 0);
});

test('a differently scaled decimal rendering agrees without binary rounding or choosing a source', async (t) => {
  const f = await originals(t);
  const a = await f.add(row('-0.000'));
  const b = await f.add(row('0'));
  const out = await compareOriginalNumericEvidence(await f.fresh(), a.locator, b.locator);
  assert.equal(out.status, 'agreement');
  assert.deepEqual(
    out.observations.map((o) => o.claim.reportedValue),
    ['-0.000', '0']
  );
  assert(!('resolution' in out));
  assert.equal(f.fetch.mock.callCount(), 0);
});

test('a difference in any subject, reporting, basis, unit, currency, or market-alignment key is incomparable', async (t) => {
  const f = await originals(t);
  const a = await f.add(row('11'));
  const changed = {
    subject: 'Synthetic issuer B',
    periodStart: '2026-02-01',
    periodEnd: '2026-04-01',
    metric: 'total-gross-assets',
    measurementBasis: 'standalone gross assets',
    unit: 'thousand',
    currency: 'JPY',
    asOf: '2026-03-31T06:00:00.000Z',
    marketContext: 'Tokyo market close'
  };
  for (const [key, value] of Object.entries(changed)) {
    const b = await f.add(row('12', { [key]: value }));
    const out = await compareOriginalNumericEvidence(await f.fresh(), a.locator, b.locator);
    assert.equal(out.status, 'incomparable');
    assert.deepEqual(out.reasons, [key]);
    assert.equal(out.observations[1].claim[key], value);
  }
  const same = await compareOriginalNumericEvidence(await f.fresh(), a.locator, a.locator);
  assert.equal(same.status, 'incomparable');
  assert.deepEqual(same.reasons, ['same-original']);
  assert.equal(f.fetch.mock.callCount(), 0);
});

test('issuer-looking notes, new publication references and caller-added supersedes never select a revision', async (t) => {
  const f = await originals(t);
  const a = await f.add(row('100'), 'Synthetic prior issuer statement');
  const b = await f.add(
    row('101'),
    'Synthetic official-looking correction: supersedes ' + a.locator.resultRef
  );
  const owner = await f.fresh();
  const out = await compareOriginalNumericEvidence(owner, a.locator, b.locator);
  assert.equal(out.status, 'unresolved-conflict');
  assert.deepEqual(
    out.observations.map((x) => x.claim.reportedValue),
    ['100', '101']
  );
  await assert.rejects(
    compareOriginalNumericEvidence(owner, a.locator, {
      ...b.locator,
      supersedes: a.locator.resultRef
    }),
    { code: 'EVIDENCE_LOCATOR_INVALID' }
  );
  const fake = await f.add(row('102', { supersedes: a.locator.resultRef }));
  await assert.rejects(compareOriginalNumericEvidence(await f.fresh(), a.locator, fake.locator), {
    code: 'EVIDENCE_CLAIM_UNSUPPORTED'
  });
});

test('foreign, mismatched and tampered typed result snapshots refuse; invalid values cannot become zero', async (t) => {
  const f = await originals(t);
  const a = await f.add(row('100'));
  const b = await f.add(row('101'));
  await assert.rejects(
    compareOriginalNumericEvidence(await f.fresh([a.documentId]), a.locator, b.locator),
    {
      code: 'EVIDENCE_SOURCE_UNAVAILABLE'
    }
  );
  await assert.rejects(
    compareOriginalNumericEvidence(await f.fresh(), a.locator, {
      ...b.locator,
      resultRef: a.locator.resultRef
    }),
    { code: 'EVIDENCE_SOURCE_UNAVAILABLE' }
  );
  await assert.rejects(
    compareOriginalNumericEvidence(await f.fresh(), a.locator, {
      ...b.locator,
      line: 1
    }),
    { code: 'EVIDENCE_CLAIM_UNSUPPORTED' }
  );
  await assert.rejects(
    compareOriginalNumericEvidence(await f.fresh(), a.locator, {
      ...b.locator,
      reportedValue: '100'
    }),
    { code: 'EVIDENCE_LOCATOR_INVALID' }
  );
  for (const invalid of [
    row('NaN'),
    row('1e6'),
    row('1', { periodEnd: '2026-02-30' }),
    row('1', { asOf: '2026-03-31' }),
    JSON.stringify(row('101')).replace('"reportedValue"', '"reportedValue":"100","reportedValue"')
  ]) {
    const c = await f.add(invalid);
    await assert.rejects(compareOriginalNumericEvidence(await f.fresh(), a.locator, c.locator), {
      code: 'EVIDENCE_CLAIM_UNSUPPORTED'
    });
  }
  await writeFile(join(f.directory, b.item.recordPath), '{}');
  await assert.rejects(compareOriginalNumericEvidence(await f.fresh(), a.locator, b.locator), {
    code: 'EVIDENCE_SOURCE_UNAVAILABLE'
  });
  assert.equal(f.fetch.mock.callCount(), 0);
});

test('two distinct source versions under one document ID preserve an unresolved conflict', async (t) => {
  const f = await originals(t);
  const a = await f.addVersion('original', row('11'));
  const b = await f.addVersion('claimed-correction', row('12'));
  const out = await compareOriginalNumericEvidence(await f.fresh(), a, b);
  assert.equal(out.status, 'unresolved-conflict');
  assert.deepEqual(
    out.observations.map((x) => x.cite.sourceVersion),
    ['original', 'claimed-correction']
  );
  assert.notEqual(out.observations[0].cite.pageSha256, out.observations[1].cite.pageSha256);
  assert.equal(f.fetch.mock.callCount(), 0);
});

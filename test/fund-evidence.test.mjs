import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localBook } from '../src/portfolio-ledger/fund-pdf-host.mts';
import { reviewFundEvidence } from '../src/portfolio-ledger/fund-evidence.mts';
import { statement } from './fixtures/fund-statement.mjs';
import { readFundPdf, reviewFundPdf } from '../src/portfolio-ledger/fund-pdf.mts';
const sample = JSON.parse(await readFile('fixtures/fund-observations.v1.json', 'utf8'))
  .observations[0];
async function subject(t) {
  const directory = await mkdtemp(join(tmpdir(), 'fund-review-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { ledger, context } = localBook(directory);
  const source = await readFundPdf(statement());
  const review = reviewFundPdf(source, {
    account: 'private-demo',
    rows: source.rows.map(({ fields }, i) => ({
      fields: { ...fields, value: i ? '8000' : '12000', units: i ? '' : '12000' },
      exclude: false
    }))
  });
  const draft = await ledger.prepare(context, review.checked.input);
  const ref = { draftId: draft.draftId, inputSha256: draft.inputSha256 };
  const receipt = await ledger.review(context, {
    ...ref,
    acknowledge: draft.anomalies.map((a) => a.id)
  });
  const { version } = await ledger.confirm(context, { ...ref, reviewSha256: receipt.reviewSha256 });
  const request = { versionId: version.versionId, on: '2028-02-29', knownBy: '2028-03-01' };
  const local = source.rows.map(({ fields: { fundCode, shareClass } }, i) => {
    const identity = { market: 'CN-OTC', code: fundCode, shareClass };
    return {
      fundCode,
      identity,
      nav: { ...sample, fund: identity },
      report: {
        fundCode,
        asOf: i ? '2026-03-31' : '2026-06-30',
        disclosedOn: '2026-07-21',
        representation: 'direct',
        sourceId: 'synthetic',
        holdings: [{ asset: 'stock', security: 'DEMO', weightBps: i ? 500 : 1000 }]
      }
    };
  });
  return { ledger, context, local, request };
}
test('only an exact confirmed owner version can dispatch an explicitly enabled public read', async (t) => {
  const { ledger, context, local, request } = await subject(t);
  const calls = [];
  const host = {
    ledger,
    local,
    readPublic: async (q) => {
      calls.push(q);
      return local.find((x) => x.fundCode === q.fundCode);
    }
  };
  assert.equal(
    (await reviewFundEvidence(host, {}, { ...request, external: true })).status,
    'denied'
  );
  assert.equal(
    (
      await reviewFundEvidence(host, context, {
        ...request,
        external: true,
        versionId: 'portfolio:' + '0'.repeat(64)
      })
    ).status,
    'empty'
  );
  const before = await ledger.history(context);
  const report = await reviewFundEvidence(host, context, request);
  assert.equal(calls.length, 0);
  assert.deepEqual(report.projection.exposures, [{ assetId: 'DEMO', weightBps: 800 }]);
  assert.equal(report.projection.coverage.undisclosedWithinMappedFundsBps, 9200);
  assert.deepEqual(
    report.contributions.map((c) => [c.contributionBps, c.asOf]),
    [
      [600, '2026-06-30'],
      [200, '2026-03-31']
    ]
  );
  assert.deepEqual(
    report.valuations.map((v) => v.valueCents),
    [1481400, null]
  );
  assert.equal(report.valuations[1].missingShares, true);
  await reviewFundEvidence(host, context, { ...request, external: true });
  assert.deepEqual(
    calls,
    local.map(({ fundCode }) => ({
      fundCode,
      holdingsAsOf: '2026-09-30',
      on: request.on,
      knownBy: request.knownBy
    }))
  );
  assert.deepEqual(await ledger.history(context), before);
});
test('feeder legs, private source failures and later or ambiguous disclosures cannot inflate known weights', async (t) => {
  const { ledger, context, local, request } = await subject(t);
  local[0].report.holdings.push({ asset: 'fund', security: '000002', weightBps: 9000 });
  local[1].report.disclosedOn = '2026-10-01';
  local[0].nav.currency = null;
  local[1].nav.disclosedOn = '2028-03-02';
  local[1].nav.retrievedAt = '2028-03-02T12:00:00.000Z';
  const data = await reviewFundEvidence({ ledger, local }, context, request);
  assert.deepEqual(data.projection.exposures, [{ assetId: 'DEMO', weightBps: 600 }]);
  assert.equal(data.projection.coverage.unmappedFundBps, 4000);
  assert.deepEqual(
    data.valuations.map((v) => v.valueCents),
    [null, null]
  );
  assert.equal(data.valuations[1].nav.status, 'publication-after-cutoff');
  local[0].report.representation = 'flattened';
  assert.equal(
    (await reviewFundEvidence({ ledger, local }, context, request)).projection.coverage.mappedBps,
    0
  );
  const missing = await reviewFundEvidence(
    {
      ledger,
      local,
      readPublic: () => {
        throw Error('do not expose');
      }
    },
    context,
    { ...request, external: true }
  );
  assert.deepEqual(missing.unmapped, ['000001', '000002']);
  assert.doesNotMatch(JSON.stringify(missing), /do not expose/);
});

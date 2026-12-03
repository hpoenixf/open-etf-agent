import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyFinancialClaims} from '../src/financial-claim-verification.mjs';
import {financialPeriod, comparisonPeriod} from '../src/financial-claim-periods.mjs';
import {linkedPdfFinancialResolver} from '../src/financial-claim-sources.mjs';
import {financialClaimsFor, fixtureSha256 as hash} from './fixtures/financial-claims.mjs';

const originalSha = hash('synthetic-financial-report'), snapshotSha = hash('synthetic-retained-table');
const claims = financialClaimsFor(originalSha);
function sources() {
  const map = new Map(), headers = ['2025-Q2', '2026-Q1', '2026-Q2'];
  for (const [ri, row] of [['Revenue', '100000000', '110000000', '120000000'], ['Net profit', '18000000', '22000000', '24000000']].entries()) {
    for (let ci = 0; ci < headers.length; ci++) {
      const text = row[ci + 1], ref = `pdf:${originalSha}:p1:t1:r${ri + 1}:c${ci + 1}`;
      map.set(ref, {schemaVersion: 'retained-financial-cell@1', ref, originalSha256: originalSha, snapshotSha256: snapshotSha,
        page: 1, pageCount: 1, pageSha256: hash('synthetic page'), text, textSha256: hash(text), synthetic: true, owner: 'project-source-manifest',
        cell: {schemaVersion: 'pdf-table-cell@1', table: 1, row: ri + 1, column: ci + 1, caption: 'Income statement (USD)', rowLabel: row[0], header: headers[ci], unit: 'USD', at: [10 + ci * 5, 10 + ri]}});
    }
  }
  return map;
}
const verify = (selected = claims, map = sources(), extra = {}) => verifyFinancialClaims({claims: selected, resolveCell: async ref => map.get(ref), ...extra});

test('same report verifies yoy, qoq, margin, unit conversion and every chart point, with source pages', async () => {
  const output = await verify();
  assert.deepEqual(output.counts, {total: 8, verified: 5, mismatch: 2, unverified: 1});
  assert.deepEqual(output.pointCounts, {total: 3, verified: 3, mismatch: 0, unverified: 0});
  assert.equal(output.results[0].expected.value, '20.00');
  assert.equal(output.results[1].expected.value, '9.09');
  assert.equal(output.results[2].expected.value, '20.00');
  assert.equal(output.results[3].expected.value, '120.00');
  assert.equal(output.results[5].expected.value, '120000000.00');
  assert.equal(output.results[5].checks.value, 'mismatch');
  assert.equal(output.results[6].checks.period, 'mismatch');
  assert.equal(output.results[6].expected, null);
  assert.deepEqual(output.results[7].reasons, ['SOURCE_MISSING']);
  assert.equal(output.results[7].expected, null);
  assert.ok(output.results[0].sources.every(s => s.page === 1 && s.originalSha256 === originalSha && s.snapshotSha256 === snapshotSha));
  assert.equal(output.publication, 'unchanged'); assert.equal(output.blocking, false);
  assert.equal(output.semanticAnswerReview, 'not-performed');
  assert.deepEqual(await verify(), output, 'same frozen claims have stable deterministic results');
});

test('quarter, fiscal year, cumulative period and adjacent-year qoq stay distinct', () => {
  assert.equal(financialPeriod('Three months ended 30 June 2026'), '2026-Q2');
  assert.equal(financialPeriod('Six months ended 30 June 2026'), '2026-6M');
  assert.equal(financialPeriod('Nine months ended 30 September 2026'), '2026-9M');
  assert.equal(financialPeriod('Twelve months ended 31 December 2026'), '2026-FY');
  assert.equal(financialPeriod('Q3 2026'), '2026-Q3');
  assert.equal(financialPeriod('2026'), '2026-FY');
  assert.equal(financialPeriod('2026-06-30'), null);
  assert.equal(financialPeriod('Three months ended 31 June 2026'), null);
  assert.equal(financialPeriod('Six months ended 30 September 2026'), null);
  assert.equal(comparisonPeriod('2026-Q1', 'qoq'), '2025-Q4');
  assert.equal(comparisonPeriod('2026-6M', 'yoy'), '2025-6M');
  assert.equal(comparisonPeriod('2026-6M', 'qoq'), null);
});

test('identical digits never waive wrong metric, ratio unit, period, or unsupported FX', async () => {
  const variants = [
    {...claims[0], id: 'metric', metric: 'Operating profit'},
    {...claims[0], id: 'unit', unit: 'USD'},
    {...claims[0], id: 'period', period: '2026-Q3'},
    {...claims[3], id: 'fx', unit: 'EUR million'}
  ];
  const output = await verify(variants);
  assert.deepEqual(output.results.map(x => x.status), ['mismatch', 'mismatch', 'mismatch', 'unverified']);
  assert.ok(output.results.every(x => x.expected === null));
  assert.deepEqual(output.results[3].reasons, ['UNIT_CONVERSION_UNSUPPORTED']);
});

test('zero/negative growth base and unsupported period keep the number unverified', async () => {
  for (const [value, reason] of [['0', 'ZERO_DENOMINATOR'], ['-100000000', 'NEGATIVE_GROWTH_BASE_REQUIRES_POLICY']]) {
    const map = sources(), source = map.get(claims[0].baseline);
    source.text = value; source.textSha256 = hash(value);
    const output = await verify([claims[0]], map);
    assert.equal(output.results[0].status, 'unverified');
    assert.deepEqual(output.results[0].reasons, [reason]);
    assert.equal(output.results[0].expected, null);
  }
  const map = sources(); map.get(claims[0].current).cell.header = '2026-06-30';
  const output = await verify([claims[0]], map);
  assert.equal(output.results[0].status, 'unverified');
  assert.deepEqual(output.results[0].reasons, ['PERIOD_UNRESOLVED']);
});

test('exact decimal arithmetic preserves large source numbers, parentheses and display rounding', async () => {
  const map = sources(), cell = map.get(claims[3].source);
  cell.text = '9007199254740993.17'; cell.textSha256 = hash(cell.text);
  const output = await verify([{...claims[3], unit: 'USD', value: cell.text}], map);
  assert.equal(output.results[0].status, 'verified');
  assert.equal(output.results[0].expected.value, cell.text);
  cell.text = '(1,234.565)'; cell.textSha256 = hash(cell.text);
  const negative = await verify([{...claims[3], unit: 'USD', value: '-1234.57'}], map);
  assert.equal(negative.results[0].status, 'verified');
  assert.equal(negative.results[0].expected.value, '-1234.57');
  const precise = await verify([{...claims[3], unit: 'USD', value: '-1234.565'}], map, {displayPlaces: 3});
  assert.equal(precise.results[0].status, 'verified');
  cell.text = '1.234'; cell.textSha256 = hash(cell.text);
  const exact = await verify([{...claims[3], operation: 'value', unit: 'USD', value: '1.234'}], map);
  assert.equal(exact.results[0].status, 'verified', 'an exact source value is valid without losing precision to default display rounding');
  assert.equal(exact.results[0].arithmetic.comparison, 'exact');
  assert.equal(exact.results[0].expected.value, '1.23', 'expected display remains governed by the host');
});

test('edited retained value, invalid unit metadata and cross-document operands cannot pass', async () => {
  const altered = sources(); altered.get(claims[0].current).text = '999';
  assert.equal((await verify([claims[0]], altered)).results[0].status, 'unverified');
  const unknown = sources(); unknown.get(claims[0].current).cell.unit = '';
  assert.equal((await verify([claims[0]], unknown)).results[0].status, 'unverified');
  const foreign = sources(); foreign.get(claims[0].current).originalSha256 = hash('other issuer');
  const output = await verify([claims[0]], foreign);
  assert.equal(output.results[0].status, 'unverified');
  assert.deepEqual(output.results[0].reasons, ['CROSS_DOCUMENT_BINDING_REQUIRED']);
});

test('revoked/unavailable source is re-resolved in a new check and error text never leaks', async () => {
  let available = true, count = 0;
  const map = sources(), resolveCell = async ref => {count++; if (!available) throw new Error('secret fixture credential: do-not-print'); return map.get(ref);};
  const first = await verifyFinancialClaims({claims: [claims[0], {...claims[0], id: 'same-again'}], resolveCell});
  assert.equal(first.counts.verified, 2); assert.equal(count, 2, 'shared refs resolved once in one bounded batch');
  available = false;
  const second = await verifyFinancialClaims({claims: [claims[0]], resolveCell});
  assert.equal(second.counts.unverified, 1); assert.equal(count, 4);
  assert.ok(!JSON.stringify(second).includes('credential'));
  assert.deepEqual(second.results[0].reasons, ['SOURCE_UNAVAILABLE']);
});

test('one bad chart point is individually inspectable and does not erase valid claims', async () => {
  const chart = structuredClone(claims[4]); chart.points[1].value = '111'; chart.points[2].source = claims[7].source;
  const output = await verify([claims[0], chart]);
  assert.deepEqual(output.counts, {total: 2, verified: 1, mismatch: 1, unverified: 0});
  assert.deepEqual(output.pointCounts, {total: 3, verified: 1, mismatch: 1, unverified: 1});
  assert.deepEqual(output.results[1].points.map(p => p.status), ['verified', 'mismatch', 'unverified']);
  assert.equal(output.results[0].status, 'verified');
});

test('malformed and oversized input is bounded; supplied formulas/precision cannot approve themselves', async () => {
  const output = await verify([{...claims[0], script: '20', displayPlaces: 0}, claims[1]]);
  assert.equal(output.results[0].status, 'unverified');
  assert.deepEqual(output.results[0].reasons, ['CLAIM_INVALID']);
  assert.equal(output.results[1].status, 'verified');
  await assert.rejects(verify([claims[0], claims[0]]), {code: 'FINANCIAL_VERIFICATION_IDS_INVALID'});
  await assert.rejects(verify(Array.from({length: 65}, (_, i) => ({...claims[0], id: String(i)}))), {code: 'FINANCIAL_VERIFICATION_INPUT_INVALID'});
  const aborted = new AbortController(); aborted.abort();
  await assert.rejects(verify([claims[0]], sources(), {signal: aborted.signal}), {name: 'AbortError'});
  const timeout = await verify([claims[3]], sources(), {sourceTimeoutMs: 5, resolveCell: () => new Promise(() => {})});
  assert.deepEqual(timeout.results[0].reasons, ['SOURCE_TIMEOUT']);
});

test('linked PDF adapter delegates exact ref/current-call authority and retains physical page identity', async () => {
  const map = sources(), original = map.get(claims[3].source), ref = 'web-pdf-cell:sha256:' + hash('read receipt');
  let seen;
  const resolver = linkedPdfFinancialResolver({callId: 'verification-current-call', resolveCell: async (...args) => {
    seen = args;
    return {kind: 'web-pdf-original-cell@1', sourceRef: ref, originalSha256: original.originalSha256,
      page: 12, pages: 50, text: original.text, sha256: original.textSha256, cell: original.cell,
      url: 'https://issuer.example/synthetic.pdf'};
  }});
  const output = await verifyFinancialClaims({claims: [{...claims[3], source: ref}], resolveCell: resolver});
  assert.deepEqual(seen, ['PDF:' + ref, 'verification-current-call']);
  assert.equal(output.results[0].status, 'verified');
  assert.equal(output.results[0].sources[0].page, 12);
  assert.equal(output.results[0].sources[0].snapshotSha256, null, 'does not invent an unavailable snapshot hash');
  assert.equal(output.results[0].sources[0].url, 'https://issuer.example/synthetic.pdf');
});

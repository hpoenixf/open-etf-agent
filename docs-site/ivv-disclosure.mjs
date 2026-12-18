import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

// Only the three fee lines needed to demonstrate the citation. Transcribed
// from the public SEC filing; this is not a copy or hash of the source HTML.
export const ivvDisclosure = Object.freeze({
  filingDate: '2026-07-31',
  accession: '0001193125-26-327930',
  sourceUrl: 'https://www.sec.gov/Archives/edgar/data/1100663/000119312526327930/d113852d497k.htm',
  mode: 'sec-filing-table-transcript',
  rows: Object.freeze([
    Object.freeze({ key: 'management-fee', english: 'Management Fee', chinese: '管理费', bps: 3 }),
    Object.freeze({
      key: 'other-expenses',
      english: 'Other Expenses',
      chinese: '其他费用',
      bps: 0
    }),
    Object.freeze({
      key: 'ivv-total-expenses',
      english: 'Total Annual Fund Operating Expenses',
      chinese: '年度运营费用合计',
      bps: 3
    })
  ])
});

export const ivvRoute = 'ivv-disclosure';
export const ivvEvidenceId = 'ivv-total-expenses';

export function checkedIvvDisclosure(disclosure = ivvDisclosure) {
  const { rows, filingDate, accession, mode, sourceUrl } = disclosure;
  assert.equal(mode, 'sec-filing-table-transcript');
  assert.equal(filingDate, '2026-07-31');
  assert.equal(accession, '0001193125-26-327930');
  assert.equal(
    sourceUrl,
    'https://www.sec.gov/Archives/edgar/data/1100663/000119312526327930/d113852d497k.htm'
  );
  assert.equal(new Set(rows.map((row) => row.key)).size, 3);
  assert.deepEqual(
    rows.map(({ key, english, bps }) => [key, english, bps]),
    [
      ['management-fee', 'Management Fee', 3],
      ['other-expenses', 'Other Expenses', 0],
      [ivvEvidenceId, 'Total Annual Fund Operating Expenses', 3]
    ]
  );
  const cited = rows.find((row) => row.key === ivvEvidenceId);
  const excerptBytes = rows
    .map(({ english, bps }) => english + ': ' + feePercentage(bps))
    .join('\n');
  const excerptSha256 = createHash('sha256').update(excerptBytes).digest('hex');
  return { ...disclosure, cited, excerptSha256 };
}

export function feePercentage(bps) {
  return (bps / 100).toFixed(2) + '%';
}

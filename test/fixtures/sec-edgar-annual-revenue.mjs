// Synthetic response projections, not a capture of an SEC or issuer response.
const original = '0000320193-25-000101';
const latest = '0000320193-26-000102';
const formRecord = [
  [latest, '2026-10-30', '2026-09-26', '10-K', 'aapl-20260926.htm'],
  [original, '2025-10-31', '2025-09-27', '10-K', 'aapl-20250927.htm']
];
const start = '2024-09-29';
const end = '2025-09-27';
export const factRecord = {
  start,
  end,
  val: 412345000000,
  accn: original,
  fy: 2025,
  fp: 'FY',
  form: '10-K',
  filed: '2025-10-31'
};
export const period = { issuer: 'AAPL', periodEnd: end };
export const submissions = (rows = formRecord) => ({
  cik: '0000320193',
  tickers: ['AAPL'],
  filings: {
    recent: Object.fromEntries(
      ['accessionNumber', 'filingDate', 'reportDate', 'form', 'primaryDocument'].map((key, i) => [
        key,
        rows.map((row) => row[i])
      ])
    )
  }
});
export const companyfacts = (rows = [factRecord]) => ({
  cik: 320193,
  entityName: 'Synthetic projection of SEC schema',
  facts: {
    'us-gaap': {
      RevenueFromContractWithCustomerExcludingAssessedTax: {
        units: { USD: rows, EUR: [{ ...factRecord, val: 123 }] }
      }
    }
  }
});
export const amendedSubmissions = () =>
  submissions([
    ['0000320193-25-000103', '2025-11-10', '2025-09-27', '10-K/A', 'aapl-20250927amendment.htm'],
    ...formRecord
  ]);

export const laterAmendment = {
  ...factRecord,
  accn: '0000320193-26-000103',
  filed: '2026-11-05',
  fy: 2026,
  form: '10-K/A'
};
export const laterAmendedSubmissions = () =>
  submissions([
    [laterAmendment.accn, laterAmendment.filed, '2026-09-26', '10-K/A', 'aapl-20260926a.htm'],
    ...formRecord
  ]);

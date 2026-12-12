import { compareEtfSnapshots, parseEtfSnapshot } from '../../src/finance/etf-compare.mjs';

const parsed = parseEtfSnapshot('{"schemaVersion":"etf-snapshot@1"}', 'json');
// @ts-expect-error A decoded document is not proof of a valid ETF snapshot.
parsed.fundId;
const report = compareEtfSnapshots(parsed, parsed, { start: '2026-10-01', end: '2026-10-31' });
const schema: 'etf-comparison@1' = report.schemaVersion;
void schema;
// @ts-expect-error Only validated endpoint comparisons have a difference.
report.returns.difference;
// @ts-expect-error Absence is not zero or any other fee.
const feeBeforeNarrowing: number = report.fees.value;
void feeBeforeNarrowing;

if (report.returns.status === 'ok') {
  const endpoints: number = report.returns.inputs.left.start + report.returns.inputs.right.end;
  const returnUnit: 'decimal-return' = report.returns.unit;
  void [endpoints, returnUnit];
  // @ts-expect-error A comparable return has endpoints, never an incomparable reason.
  report.returns.reason;
}
if (report.holdings.status === 'incomparable') {
  const unusable: null = report.holdings.value;
  void unusable;
  // @ts-expect-error An incomparable holding has no verified overlap inputs.
  report.holdings.inputs;
}
if (report.fees.status === 'missing') {
  const absent: string[] = report.fees.missing;
  void absent;
  // @ts-expect-error An absent fee cannot carry a verified unit.
  report.fees.unit;
}

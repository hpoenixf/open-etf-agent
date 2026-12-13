import { compareEtfSnapshots } from '../../src/finance/etf-compare.mts';
import { renderEtfComparisonReport } from '../../src/finance/etf-compare-report.mts';

declare const rawLeft: unknown;
declare const rawRight: unknown;
const input = compareEtfSnapshots(rawLeft, rawRight, { start: '2030-01-01', end: '2030-01-02' });
const document: string = renderEtfComparisonReport(input, ['a'.repeat(64), 'b'.repeat(64)]);
void document;
// @ts-expect-error The report is bound to both original input digests.
renderEtfComparisonReport(input, ['a'.repeat(64)]);
// @ts-expect-error Raw snapshots are not accepted as compiled comparisons.
renderEtfComparisonReport(rawLeft, ['a'.repeat(64), 'b'.repeat(64)]);

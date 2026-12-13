import {
  generateFinancialReport,
  verifyFinancialReport,
  traceFinancialValue
} from '../../src/finance/report/financial-report-report.mts';

const result = await verifyFinancialReport({ directory: 'bundle' });
const manifestSHA: string = result.manifestSha256;
void manifestSHA;
// @ts-expect-error A bundle writer requires a pinned lock, not today's date.
void generateFinancialReport({ directory: 'workspace', outputDirectory: 'bundle' });
// @ts-expect-error A trace requires a checked metric/comparison identifier.
void traceFinancialValue({ directory: 'bundle' });

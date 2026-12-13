import {
  compileFinancialDataset,
  parseFinancialNumber
} from '../../src/finance/report/financial-report-metrics.mts';
import type { FinancialDisclosureSource } from '../../src/finance/report/financial-report-metrics.mts';
import { runFinancialReportCli } from '../../src/finance/report/financial-report-cli.mts';

const amount = parseFinancialNumber('—');
// @ts-expect-error An unreported amount must not be treated as zero.
const scalar: number = amount;
void scalar;
declare const plan: unknown;
declare const committed: ReadonlyMap<string, FinancialDisclosureSource>;
const data = compileFinancialDataset(plan, committed);
const receipt: string = data.metrics[0].receiptId;
void receipt;
// @ts-expect-error Provenance needs a locked disclosure/evidence map, not URLs.
compileFinancialDataset(plan, ['https://example.invalid']);
// @ts-expect-error CLI accepts a tokenized argument list.
void runFinancialReportCli('verify');

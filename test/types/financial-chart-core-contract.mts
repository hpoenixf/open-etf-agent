import {
  compileFinancialChart,
  sealFinancialChartEvidence
} from '../../src/finance/chart/core.mts';
declare const evidence: unknown;
const committed = sealFinancialChartEvidence(evidence);
const modelValue = committed.data.rows[0].value;
if (typeof modelValue === 'object' && modelValue !== null) {
  const open: number = modelValue.open;
  void open;
}
// @ts-expect-error An evidence value is not a numeric point until the union is narrowed.
const scalar: number = modelValue;
void scalar;
// @ts-expect-error A chart needs evidence carried by the trusted reader.
await compileFinancialChart({ runId: 'run', selection: {} });

import { sealDataset } from '../../src/finance/chart/input.mts';
import { openChartCompute } from '../../src/finance/chart/compute.mts';

declare const rawDataset: unknown;
const receipt = sealDataset(rawDataset, 'run-1').receipts[0];
const identifier: string = receipt.receiptId;
const status: 'succeeded' = receipt.status;
void [identifier, status];
// @ts-expect-error Receipt stamping must identify the run.
sealDataset(rawDataset, null);

const chart = openChartCompute({ resolveCell: async () => ({ cell: { unit: 'CNY' }, text: '1' }) });
const result = await chart.execute({ script: 'sum(sales)', inputs: { sales: [1, null, 2] } }, {});
if (result.status === 'computed') {
  const computed: 'computed-unverified' = result.provenance;
  const amount: number | null | (number | null)[] = result.value;
  void [computed, amount];
} else {
  // @ts-expect-error Failed formula results cannot be used as chart values.
  void result.value;
}

import {
  composeOrderedAnswer,
  projectOrderedAnswerCharts
} from '../../src/finance/chart/ordered-answer.mts';
import { openSuppliedChartTools } from '../../src/finance/chart/owner.mts';

const fake = { integrity: 'sha', values: [1, 2, 3] };
const parts = [{ text: 'answer', chartIds: ['sha'] }];
const projected = projectOrderedAnswerCharts(parts, [fake]);
const view = projected.items[0];
if (view.type === 'chart') {
  const values: number[] = view.view.values;
  void values;
} else {
  // @ts-expect-error Markdown is not a chart view.
  void view.view;
}
const composed = composeOrderedAnswer(
  { parts, views: [fake], savedText: 'answer' },
  {
    markdown: (text) => text.length,
    chartSlot: () => ({ type: 'slot' })
  }
);
const slot: string | undefined = composed?.jobs[0].slot.type;
void slot;

// @ts-expect-error An operator-supplied dataset must be recovered from the frozen operator text.
openSuppliedChartTools({ runId: 'run-1', readRun: () => null });

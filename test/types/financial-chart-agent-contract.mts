import {
  addExplicitOperatorChartEvents,
  openAgentChart,
  readAgentChartViews
} from '../../src/finance/chart/agent.mts';

const run = { runId: 'run-1', snapshot: { messages: [] } };
const chart = openAgentChart({ readRun: () => run, operatorText: '合成数据' });
const view = await chart.execute({ dataset: {} }, { callId: 'call-1' });
if (view.status === 'saved') {
  const events = addExplicitOperatorChartEvents(view.view, '标出 2030-01-01 的「公告」');
  const integrity: string = events.integrity;
  void integrity;
} else {
  // @ts-expect-error An unavailable projection has no chart.
  void view.view;
}
// @ts-expect-error A tool invocation must be bound to its committed call ID.
void chart.execute({ dataset: {} }, {});
// @ts-expect-error A chart view must be projected from a run snapshot, not raw messages.
void readAgentChartViews([]);

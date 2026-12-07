import test from 'node:test';
import assert from 'node:assert/strict';
import { openSuppliedChartTools, readOwnerChartViews } from '../src/financial-chart-owner.mjs';
import { INPUT_CHART_AUTO } from '../src/financial-chart-input.mjs';

const dates = ['2026-08-01', '2026-08-10', '2026-08-15', '2026-08-24'];
const d = {
  kind: 'financial-dual-line',
  unit: 'million tonnes',
  asOf: dates.at(-1),
  keys: dates,
  series: [
    { label: 'Synthetic output', unit: 'million tonnes', values: [26, 30, null, 35] },
    { label: 'Synthetic share', unit: '%', values: [6, 7, 9, 8] }
  ]
};
const fence = '\n```financial-chart-data\n' + JSON.stringify(d) + '\n```';
async function read(prose) {
  const operatorText = prose + fence;
  const run = {
    runId: 'synthetic-event-owner',
    status: 'completed',
    rootStatus: 'completed',
    snapshot: { messages: [] }
  };
  const [source, chart] = openSuppliedChartTools({
    runId: run.runId,
    operatorText,
    readRun: () => run
  });
  async function use(tool, id, args) {
    tool.validate(args);
    const call = { id, name: tool.name, arguments: args };
    const value = await tool.execute(args, { callId: id });
    await tool.verifyResult(value, { call });
    run.snapshot.messages.push(
      { role: 'assistant', calls: [call] },
      {
        role: 'tool',
        callId: id,
        result: { callId: id, status: 'succeeded', dispatched: true, value }
      }
    );
    return value;
  }
  await use(chart, 'chart', await use(source, 'source', {}));
  return (await readOwnerChartViews(run, { operatorText, chartSkill: INPUT_CHART_AUTO }))[0];
}
test('supplied-data real tool path recovers exact event dates from frozen operator intent on cold read', async () => {
  const before = await read('只用合成数据。');
  const withEvent = await read(
    '只用合成数据。标出 2026-08-12 的「合成项目-编号8」，缺失不要补造。\n标注 2026-08-15 的「合成项目-编号10」。'
  );
  assert.deepEqual(withEvent.events, [
    { date: '2026-08-12', label: '合成项目-编号8', series: 0 },
    { date: '2026-08-15', label: '合成项目-编号10', series: 0 }
  ]);
  assert.deepEqual(withEvent.keys, before.keys);
  assert.deepEqual(withEvent.series, before.series);
  assert.notEqual(withEvent.integrity, before.integrity);
});
test('dates outside the view, conversational mentions and fenced annotations are not chart evidence', async () => {
  const v = await read(
    '之前提过 2026-08-10 的「没要求的事件」。标注 2026-09-01 的「在范围外」。\n```text\n标注 2026-08-10 的「引文未标」。\n```'
  );
  // Multiple fences of other kinds never make their contents an operator instruction.
  assert.equal(v.events, undefined);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { suppliedChartDatasets } from '../src/finance/chart/input.mts';
import {
  compileFinancialChart,
  projectFinancialChart,
  sealFinancialChartEvidence
} from '../src/finance/chart/core.mts';
import { openAgentChart, readAgentChartViews } from '../src/finance/chart/agent.mts';
import { chartDisplayKey } from '../src/research-project/control-policy.mts';
import { createFinancialChartView } from '../dist/browser/financial-chart-view.mjs';

const runId = 'dual-axis-synthetic-fixture';
const keys = ['2026-01-01', '2026-01-03', '2026-01-11', '2026-02-11', '2026-03-12'];
const asOf = keys.at(-1);
const make = (kind, unit, series) => ({
  kind,
  unit,
  series: series.map(([label, unit, values]) => ({ label, unit, values })),
  keys,
  asOf
});
const mixed = [
  ['Reserve', 'tonne', [20, 19, null, 21, 23]],
  ['Change', '%', [0.2, 1.3, 2.4, null, 3.7]]
];
const stack = make('financial-stacked-area-line', 'million tonnes', [
  ['Food', 'million tonnes', [2, 3, 8, 4, 5]],
  ['Industry', 'million tonnes', [1, 2, null, 2, 4]],
  ['Industrial share', '%', [33, 40, 50, null, 44]]
]);
const text = (d) => '\x60\x60\x60financial-chart-data\n' + JSON.stringify(d) + '\n\x60\x60\x60';
const read = (d) => suppliedChartDatasets(text(d), runId);
function setup(d) {
  const [incoming] = read(d);
  assert.ok(incoming, d.kind);
  const { kind, receipts } = incoming;
  return {
    records: receipts,
    selection: { kind, receiptIds: receipts.map((r) => r.receiptId) },
    readCommittedEvidence: ({ receiptId }) => receipts.find((r) => r.receiptId === receiptId)
  };
}
function draw(view) {
  const nodes = [];
  const make = (tag) => {
    const n = {
      tag,
      textContent: '',
      attrs: {},
      children: [],
      events: {},
      append(...x) {
        this.children.push(...x);
      },
      replaceChildren(...x) {
        this.children = x;
      },
      setAttribute(k, v) {
        this.attrs[k] = v;
      },
      addEventListener(k, f) {
        this.events[k] = f;
      }
    };
    nodes.push(n);
    return n;
  };
  createFinancialChartView({ createElement: make, createElementNS: (_, tag) => make(tag) }, view);
  return nodes;
}
test('all new chart kinds survive saved ToolResult and cold projection without changing their absolute values', async () => {
  for (const d of [
    make('financial-dual-combo', 'tonne', mixed),
    make('financial-dual-line', 'tonne', mixed),
    stack
  ]) {
    const x = setup(d),
      spec = await compileFinancialChart({ runId, ...x });
    const view = await projectFinancialChart({
      runId,
      callId: 'chart',
      readCommittedEvidence: x.readCommittedEvidence,
      readCommittedChartResult: () => ({
        runId,
        callId: 'chart',
        dispatched: true,
        name: 'build_financial_chart',
        status: 'succeeded',
        arguments: x.selection,
        value: spec
      })
    });
    assert.deepEqual(view.axes, { left: { unit: d.unit }, right: { unit: '%' } });
    assert.deepEqual(
      view.series.map((s) => s.values),
      d.series.map((s) => s.values)
    );
    assert.deepEqual(
      view.series.map((s) => s.axis),
      d.series.map((_, i) => (i === d.series.length - 1 ? 'right' : 'left'))
    );
    const nodes = draw(view);
    assert.ok(nodes.some((n) => n.tag === 'svg' && n.attrs.viewBox === '0 0 640 320'));
    assert.ok(nodes.some((n) => n.tag === 'text' && n.textContent === '左轴 ' + d.unit));
    assert.ok(nodes.some((n) => n.tag === 'text' && n.textContent === '右轴 %'));
    assert.ok(nodes.some((n) => n.tag === 'th' && n.textContent.includes('（%）')));
    if (d === stack) {
      const fills = nodes.filter(
        (n) => n.tag === 'polygon' && n.attrs['data-chart-mark'] === 'stack-area'
      );
      assert.equal(fills.length, 4); // two contiguous segments per component, separated at the missing contribution
      const leftGap = d.keys[2];
      assert.ok(
        nodes
          .find((n) => n.attrs['aria-label']?.startsWith(leftGap))
          ?.attrs['aria-label'].includes('Industry（左轴） 缺失')
      );
    }
    const point = nodes.find((n) => n.attrs['aria-label']?.startsWith(keys[1]));
    assert.match(point.attrs['aria-label'], /右轴.* %/);
    assert.ok(point.attrs['aria-label'].includes(d.unit));
    const changed = {
      ...view,
      series: view.series.map((s, i) => (i === d.series.length - 1 ? { ...s, unit: 'count' } : s))
    };
    assert.notEqual(chartDisplayKey(changed), chartDisplayKey(view));
    assert.throws(() => draw(changed), /Invalid approved/);
    await assert.rejects(
      projectFinancialChart({
        runId,
        callId: 'chart',
        readCommittedEvidence: x.readCommittedEvidence,
        readCommittedChartResult: () => ({
          runId,
          callId: 'chart',
          dispatched: true,
          name: 'build_financial_chart',
          status: 'succeeded',
          arguments: x.selection,
          value: { ...spec, axes: { left: { unit: 'CNY' }, right: { unit: '%' } } }
        })
      }),
      { code: 'CHART_RESULT_CHANGED' }
    );
  }
});
test('mixed-unit input is explicit, ordered, aligned, cannot silently normalize or stack percentages', async () => {
  const dual = make('financial-dual-line', 'tonne', mixed);
  for (const d of [
    { ...dual, kind: 'financial-multi-line' },
    { ...dual, unit: 'CNY' },
    { ...dual, series: dual.series.map((x) => ({ ...x, unit: 'tonne' })) },
    { ...dual, series: dual.series.map(({ unit, ...s }) => s) },
    {
      ...dual,
      series: [...dual.series, { label: 'unexpected', unit: 'count', values: [1, 2, 3, 4, 5] }]
    },
    { ...stack, series: [stack.series[0], { ...stack.series[1], unit: 'tonne' }, stack.series[2]] },
    {
      ...stack,
      series: [
        stack.series[0],
        { ...stack.series[1], values: [null, 1, null, 4, null] },
        stack.series[2]
      ]
    },
    {
      ...stack,
      series: [
        stack.series[0],
        { ...stack.series[1], values: [-1, 2, null, 2, 4] },
        stack.series[2]
      ]
    },
    {
      ...stack,
      series: [
        stack.series[0],
        stack.series[1],
        { ...stack.series[2], values: [101, 40, 50, null, 44] }
      ]
    },
    { ...stack, series: [stack.series[0], stack.series[1], { ...stack.series[2], unit: 'count' }] }
  ])
    assert.deepEqual(read(d), [], JSON.stringify(d));
  const x = setup(dual);
  const [left, right] = x.records;
  const changed = sealFinancialChartEvidence({ ...right.data, rows: right.data.rows.slice(1) });
  const misleading = { ...right, ...changed };
  await assert.rejects(
    compileFinancialChart({
      runId,
      selection: { kind: dual.kind, receiptIds: [left.receiptId, misleading.receiptId] },
      readCommittedEvidence: ({ receiptId }) =>
        [left, misleading].find((r) => r.receiptId === receiptId)
    }),
    { code: 'CHART_NONCOMPARABLE' }
  );
});
test('agent skill accepts bilingual aliases, saves both explicit units, and reuses the committed view without any provider', async () => {
  const dataset = make('双轴柱线图', '吨', [
    ['Reserve', '吨', mixed[0][2]],
    ['Change', '百分比', mixed[1][2]]
  ]);
  const call = { id: 'chart', name: 'render_financial_chart', arguments: { dataset } };
  const messages = [{ role: 'assistant', calls: [call] }];
  const run = { runId, snapshot: { messages } };
  const tool = openAgentChart({ readRun: () => run });
  assert.ok(
    tool.parameters.properties.dataset.properties.kind.enum.includes('financial-dual-combo')
  );
  const response = await tool.execute(call.arguments, { callId: call.id });
  assert.equal(response.status, 'saved');
  assert.deepEqual(response.view.axes, { left: { unit: 'tonne' }, right: { unit: '%' } });
  assert.equal(response.view.provenance, 'agent-supplied');
  messages.push({
    role: 'tool',
    callId: call.id,
    result: {
      callId: call.id,
      status: 'succeeded',
      dispatched: true,
      effective: call,
      value: response
    }
  });
  assert.deepEqual(await readAgentChartViews(run), [response.view]);
});

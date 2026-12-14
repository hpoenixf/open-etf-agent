import test from 'node:test';
import assert from 'node:assert/strict';
import { projectOrderedAnswerCharts } from '../src/finance/chart/ordered-answer.mts';
const A = { title: 'Retained chart A', integrity: 'a'.repeat(64) };
const B = { title: 'Retained chart B', integrity: 'b'.repeat(64) };

test('model-selected blocks, not drawing order, govern path and readback', () => {
  const parts = [
    { text: 'First discussion', chartIds: [A.integrity] },
    { text: 'Second discussion', chartIds: [B.integrity] }
  ];
  const saved = JSON.stringify({ parts, views: [B, A] });
  const { parts: p, views: v } = JSON.parse(saved);
  const a = projectOrderedAnswerCharts(p, v);
  assert.deepEqual(a.items, [
    { type: 'markdown', text: 'First discussion' },
    { type: 'chart', view: A },
    { type: 'markdown', text: 'Second discussion' },
    { type: 'chart', view: B }
  ]);
  assert.deepEqual(a.unplaced, []);
  assert.equal(
    a.items
      .filter((x) => x.type === 'markdown')
      .map((x) => x.text)
      .join('\n'),
    'First discussion\nSecond discussion'
  );
});

test('an unknown, ambiguous or repeated chart cannot become an inline claim', () => {
  const other = { ...B, title: 'Other chart' };
  const a = projectOrderedAnswerCharts(
    [{ text: 'Text', chartIds: ['c'.repeat(64), B.integrity, A.integrity, A.integrity] }],
    [B, other, A]
  );
  assert.deepEqual(a.items, [
    { type: 'markdown', text: 'Text' },
    { type: 'chart', view: A }
  ]);
  assert.deepEqual(a.unplaced, [B, other]);
});

test('screen and PNG share authored block order; legacy and incompletely stored text safely fall back', async () => {
  const { composeOrderedAnswer } = await import('../src/finance/chart/ordered-answer.mts');
  const { answerImageBlocks } = await import('../dist/browser/answer-image.mjs');
  const txt = (textContent) => ({ nodeType: 3, textContent });
  const p = (t) => ({ tagName: 'P', nodeType: 1, childNodes: [txt(t)] });
  const figure = (view) => ({ tagName: 'FIGURE', title: view.title });
  const callbacks = {
    markdown: p,
    chartSlot: () => ({ tagName: 'SECTION', className: 'answer-chart-inline', children: [] })
  };
  const manifest = [
    { text: 'First', chartIds: [A.integrity] },
    { text: 'Second', chartIds: [B.integrity] }
  ];
  const payload = JSON.parse(
    JSON.stringify({ parts: manifest, views: [B, A], savedText: 'First\r\n\r\nSecond' })
  );
  const render = composeOrderedAnswer(payload, callbacks);
  const painted = render.jobs.map(({ chart, slot }) => {
    const fig = figure(chart);
    slot.children.push(fig);
    return fig;
  });
  assert.deepEqual(
    render.blocks.map((block) => block.childNodes?.[0]?.textContent ?? block.children[0].title),
    ['First', A.title, 'Second', B.title]
  );
  assert.deepEqual(
    answerImageBlocks(render.blocks, [...painted].reverse()).map(
      (block) => block.figure?.title ?? block.text
    ),
    ['First', A.title, 'Second', B.title]
  );
  assert.equal(composeOrderedAnswer({ ...payload, parts: [] }, callbacks), null);
  assert.equal(composeOrderedAnswer({ ...payload, parts: manifest.slice(0, 1) }, callbacks), null);
  assert.equal(
    composeOrderedAnswer(
      { ...payload, savedText: 'First\n\nSecond\n\nAdditional final content' },
      callbacks
    ),
    null
  );
});

test('legacy render metadata resolves only real, unambiguous receipts of this turn', async () => {
  const { resolveOrderedChartParts } = await import('../src/finance/chart/ordered-answer.mts');
  const ref = (letter) => 'chart-evidence:sha256:' + letter.repeat(64);
  const withRefs = (view, ...keys) => ({
    ...view,
    series: keys.map((receiptId) => ({ receiptId }))
  });
  const first = withRefs(A, ref('c'), ref('f'));
  const second = withRefs(B, ref('d'), ref('f'));
  assert.deepEqual(
    resolveOrderedChartParts(
      [
        { markdown: 'A', chartRefs: [ref('e'), ref('f'), ref('c'), ref('c')] },
        { markdown: 'B', chartRefs: [ref('c'), ref('d')] },
        { markdown: 'C' }
      ],
      [second, first]
    ),
    [
      { text: 'A', chartIds: [A.integrity] },
      { text: 'B', chartIds: [B.integrity] },
      { text: 'C', chartIds: [] }
    ]
  );
  assert.deepEqual(
    resolveOrderedChartParts([{ markdown: 'A', chartRefs: [ref('c')] }], [first, first]),
    [{ text: 'A', chartIds: [] }]
  );
});

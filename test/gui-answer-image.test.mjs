import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { brandPaths, brandViewBox } from '../dist/browser/brand-mark.mjs';
import assert from 'node:assert/strict';
import {
  answerImageBlocks,
  wrapAnswerImageText,
  downloadAnswerImage
} from '../dist/browser/answer-image.mjs';

const txt = (textContent) => ({ nodeType: 3, textContent });
const el = (tagName, ...childNodes) => ({
  tagName,
  nodeType: 1,
  childNodes,
  children: childNodes.filter((n) => n.nodeType === 1)
});

test('export uses only structured answer text, preserving headings, rows and line breaks', () => {
  const table = el('TABLE');
  table.rows = [
    { cells: [el('TH', txt('指数')), el('TH', txt('表现'))] },
    { cells: [el('TD', txt('甲')), el('TD', txt('+3%'))] }
  ];
  const a = el(
    'DIV',
    el('H2', txt('观察')),
    el('P', txt('第一行'), el('BR'), el('A', txt('来源')))
  );
  const code = el('DIV', el('PRE', el('CODE', txt('a\nb'))));
  assert.deepEqual(
    answerImageBlocks([a, code]).map(({ kind, text }) => ({ kind, text })),
    [
      { kind: 'heading', text: '观察' },
      { kind: 'paragraph', text: '第一行\n来源' },
      { kind: 'code', text: 'a\nb' }
    ]
  );
  const b = el('DIV', el('DIV', table), el('OL', el('LI', el('P', txt('证据')))));
  const [grid, item] = answerImageBlocks([b]);
  assert.deepEqual(
    grid.cells.map((row) => row.map((cell) => cell.runs.map((r) => r.text).join(''))),
    [
      ['指数', '表现'],
      ['甲', '+3%']
    ]
  );
  assert.equal(item.marker, '1.');
  assert.equal(item.text, '证据');
});

test('wrap preserves graphemes and blank code lines', () => {
  assert.deepEqual(
    wrapAnswerImageText('甲👩‍💻乙\n\n丙', 1, (x) => [...new Intl.Segmenter().segment(x)].length),
    ['甲', '👩‍💻', '乙', '', '丙']
  );
});

test('image export draws the full supplied answer and downloads locally as PNG', async () => {
  const drawn = [],
    paths = [];
  const ctx = {
    measureText(text) {
      return { width: text.length * 12 };
    },
    fillRect() {},
    save() {},
    restore() {},
    translate() {},
    scale() {},
    fill(p) {
      paths.push(p.d);
    },
    stroke(p) {
      paths.push(p.d);
    },
    fillText(text, x, y) {
      drawn.push({ text, x, y, font: this.font });
    }
  };
  const canvas = {
    getContext: (k) => (assert.equal(k, '2d'), ctx),
    toBlob(cb, type) {
      assert.equal(type, 'image/png');
      cb(new Blob(['synthetic-bytes'], { type }));
    }
  };
  let clicked = false;
  const link = {
    click() {
      clicked = true;
      assert.match(this.href, /^blob:/);
      assert.equal(this.download, 'etf-answer-turn-1.png');
    },
    remove() {}
  };
  const doc = {
    defaultView: {
      Path2D: class {
        constructor(d) {
          this.d = d;
        }
      }
    },
    createElement(tag) {
      return tag === 'canvas' ? canvas : link;
    },
    body: {
      append(x) {
        assert.equal(x, link);
      }
    }
  };
  const table = el('TABLE');
  table.rows = [{ cells: [el('TH', txt('指标')), el('TH', txt('数值'))] }];
  await downloadAnswerImage(
    doc,
    [
      el(
        'DIV',
        el('H2', txt('示例标题')),
        el('P', txt('仅回答正文')),
        el('P', txt('第二段正文')),
        table
      )
    ],
    'turn-1'
  );
  assert.ok(clicked);
  const paragraph = drawn.find((x) => x.text === '仅回答正文');
  assert.match(paragraph.font, /34px/);
  assert.equal(drawn.find((x) => x.text === '第二段正文').y - paragraph.y, 78);
  assert.match(drawn.find((x) => x.text === '示例标题').font, /42px/);
  assert.match(drawn.find((x) => x.text === '指标').font, /600 27px/);
  assert.ok(drawn.find((x) => x.text === '指标').x < drawn.find((x) => x.text === '数值').x);
  assert.match(drawn.at(-1).font, /24px/);
  assert.equal(drawn.at(-1).text, '来自 open-etf-agent');
  assert.deepEqual(
    paths,
    brandPaths.map((x) => x.d)
  );
  assert.ok(drawn.at(-1).y > drawn.find((x) => x.text === '仅回答正文').y);
  assert.ok(drawn.at(-1).y < canvas.height);
  assert.equal(canvas.width, 960);
  assert.ok(canvas.height > 150);
  await assert.rejects(
    downloadAnswerImage(doc, [el('PRE', txt('字'.repeat(40001)))], 'large'),
    /ANSWER_IMAGE_TOO_LONG/
  );
});

test('the site artwork exactly matches the local image watermark paths', async () => {
  const svg = await readFile(new URL('../src/gui/brand.svg', import.meta.url), 'utf8');
  assert.ok(svg.includes('viewBox="' + brandViewBox + '"'));
  assert.deepEqual(
    [...svg.matchAll(/<path d="([^"]+)"/g)].map((x) => x[1]),
    brandPaths.map((x) => x.d)
  );
  assert.doesNotMatch(svg, /<script|(?:href|src)=/i);
});

test('draws chart primitives without external image loads and isolates broken charts', async () => {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = (localName, attrs = {}, label = '') => ({
    localName,
    namespaceURI: ns,
    getAttribute: (k) => attrs[k] ?? null,
    textContent: label,
    children: []
  });
  const plot = svg('svg', { viewBox: '0 0 640 320' });
  plot.children.push(
    svg('path', { d: 'M 0 2 L 90 90', stroke: '#123456', fill: 'none' }),
    svg('text', { x: '10', y: '20' }, '一季度')
  );
  const event = svg('g', { class: 'financial-chart-event' });
  event.children.push(
    svg('text', { x: '80', y: '20' }, '01-02 发行公告'),
    svg('line', {
      x1: '90',
      x2: '90',
      y1: '24',
      y2: '79',
      stroke: '#596573',
      'stroke-dasharray': '4 3'
    }),
    svg('circle', { cx: '90', cy: '79', r: '5', fill: '#f59e0b' })
  );
  plot.children.push(event);
  const note = (textContent, live = false) => ({
    localName: 'p',
    textContent,
    hasAttribute: (k) => live && k === 'aria-live'
  });
  const chart = (main) => ({
    children: [
      main,
      note('合成样例，不是实时数据。'),
      note('纵轴基准：100 亿元（刻度为相对值）'),
      note('悬停状态', true)
    ],
    querySelector: (k) => (k === 'figcaption' ? { textContent: '报告图表 · 亿元' } : null),
    querySelectorAll: () => []
  });
  const painted = [],
    drawn = [],
    dashes = [];
  function context() {
    return {
      scale() {},
      save() {},
      restore() {},
      translate() {},
      fillRect() {},
      measureText: (t) => ({ width: t.length * 12 }),
      setLineDash(d) {
        dashes.push(d);
      },
      fill(p) {
        painted.push(p.data);
      },
      stroke(p) {
        painted.push(p.data);
      },
      fillText(t, x, y) {
        drawn.push([t, x, y, this.font]);
      },
      drawImage(c) {
        painted.push(c.width);
      }
    };
  }
  const canvas = () => ({
    getContext: () => context(),
    toBlob(cb) {
      cb(new Blob(['PNG']));
    }
  });
  const link = { click() {}, remove() {} };
  const doc = {
    defaultView: {
      Path2D: class {
        constructor(data) {
          this.data = data;
        }
      }
    },
    createElement: (tag) => (tag === 'canvas' ? canvas() : link),
    body: { append() {} }
  };
  const article = el(
    'DIV',
    el('H3', txt('次级标题')),
    el('BLOCKQUOTE', el('P', el('STRONG', txt('重点')))),
    el('UL', el('LI', txt('条目'), el('UL', el('LI', txt('子项')))))
  );
  await downloadAnswerImage(doc, [article], 'chart-export', [chart(svg('svg')), chart(plot)]);
  assert.ok(painted.includes('M 0 2 L 90 90'));
  assert.ok(painted.includes(816));
  assert.ok(drawn.some(([v]) => v === '一季度'));
  assert.ok(painted.includes('M 90 24 L 90 79'));
  assert.deepEqual(dashes, [[4, 3], []]);
  assert.ok(drawn.some(([v]) => v === '01-02 发行公告'));
  assert.ok(drawn.some(([v]) => v === '合成样例，不是实时数据。'));
  assert.ok(drawn.some(([v]) => v.includes('纵轴基准：100')));
  assert.ok(!drawn.some(([v]) => v === '悬停状态'));
  assert.ok(drawn.find(([v]) => v === '重点')[3].startsWith('600'));
  assert.ok(drawn.find(([v]) => v === '子项')[1] > drawn.find(([v]) => v === '条目')[1]);
  assert.ok(drawn.some(([v]) => v === '未能纳入 1 张图表，请在原回答中查看。'));
  assert.equal(drawn.at(-1)[0], '来自 open-etf-agent');
});

test('Markdown export projection skips inline chart DOM which is exported through the dedicated chart list', () => {
  const slot = { ...el('SECTION', el('P', txt('图表数据'))), className: 'answer-chart-inline' };
  assert.deepEqual(
    answerImageBlocks([el('DIV', el('P', txt('正文')), slot)]).map((b) => b.text),
    ['正文']
  );
});

test('PNG paints anchored figures where they occur and unanchored figures once at the end', async () => {
  const ns = 'http://www.w3.org/2000/svg';
  const makeFigure = (caption) => ({
    tagName: 'FIGURE',
    nodeType: 1,
    children: [
      {
        localName: 'svg',
        namespaceURI: ns,
        children: [],
        getAttribute: (n) => (n === 'viewBox' ? '0 0 640 320' : null)
      }
    ],
    querySelector: (k) => (k === 'figcaption' ? { textContent: caption } : null),
    querySelectorAll: () => []
  });
  const first = makeFigure('图一'),
    second = makeFigure('图二'),
    tail = makeFigure('其他图'),
    unknown = makeFigure('非导出图');
  const slot = (...p) => ({ ...el('SECTION', ...p), className: 'answer-chart-inline' });
  const root = [
    el(
      'DIV',
      el('H2', txt('开头')),
      slot(first),
      el('H2', txt('中段')),
      slot(second, unknown),
      slot(first)
    ),
    el('DIV', el('P', txt('末段正文')))
  ];
  const figures = [tail, second, first, second];
  const plan = answerImageBlocks(root, figures);
  assert.deepEqual(
    plan.map((b) => b.figure ?? b.text),
    ['开头', first, '中段', second, '末段正文', tail]
  );
  const drawn = [],
    plots = [];
  const context = () => ({
    scale() {},
    fillRect() {},
    measureText: (t) => ({ width: t.length * 12 }),
    fill() {},
    stroke() {},
    save() {},
    restore() {},
    translate() {},
    fillText(t, x, y) {
      drawn.push({ t, y });
    },
    drawImage(_, x, y) {
      plots.push(y);
    }
  });
  const doc = {
    defaultView: { Path2D: class {} },
    body: { append() {} },
    createElement(tag) {
      return tag === 'canvas'
        ? {
            getContext: context,
            toBlob(cb) {
              cb(new Blob(['PNG']));
            }
          }
        : { click() {}, remove() {} };
    }
  };
  await downloadAnswerImage(doc, root, 'order-1', figures);
  const val = (name) => drawn.find((x) => x.t === name).y;
  assert.equal(plots.length, 3);
  assert.ok(val('开头') < val('图一') && val('图一') < plots[0] && plots[0] < val('中段'));
  assert.ok(val('中段') < val('图二') && val('图二') < plots[1] && plots[1] < val('末段正文'));
  assert.ok(val('末段正文') < val('其他图') && val('其他图') < plots[2]);
  assert.ok(!drawn.some((x) => x.t === '非导出图'));
  drawn.length = 0;
  plots.length = 0;
  const long = [el('DIV', slot(first), el('P', txt('正文\n'.repeat(328) + '保留末行')))];
  await downloadAnswerImage(doc, long, 'long-but-usable', [first]);
  assert.equal(plots.length, 0);
  assert.ok(drawn.some((x) => x.t === '保留末行'));
  assert.ok(drawn.some((x) => x.t === '未能纳入 1 张图表，请在原回答中查看。'));
});

test('PNG projection preserves the overview location and excludes foreign figures', () => {
  const plot = el('FIGURE'),
    foreign = el('FIGURE');
  const section = {
    ...el('SECTION', el('H3', txt('图表概览')), plot, foreign),
    className: 'answer-chart-overview'
  };
  const blocks = answerImageBlocks(
    [el('DIV', el('H1', txt('开头')), section, el('H2', txt('市场结构')))],
    [plot]
  );
  assert.deepEqual(
    blocks.map((b) => b.figure ?? b.text),
    ['开头', '图表概览', plot, '市场结构']
  );
});

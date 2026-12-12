import { drawBrandMark as drawBrowserBrandMark } from './brand-mark.mjs';

type AnswerNode = Node & Partial<Pick<Element, 'tagName' | 'children' | 'className'>>;
type InlineFlags = Readonly<
  Partial<Record<'bold' | 'italic' | 'mono' | 'link' | 'strike', boolean>>
>;
type InlineRun = InlineFlags & { text: string };
type BlockPosition = { indent: number; quote: number };
type ImageCell = { runs: InlineRun[]; head: boolean };
type TextBlockDetail = {
  paragraph: BlockPosition & { marker?: string };
  heading: BlockPosition & { level: number };
  code: BlockPosition;
  rule: BlockPosition;
  table: BlockPosition & { cells: ImageCell[][] };
};
type TextBlockKind = keyof TextBlockDetail;
type TextBlockInput = {
  [K in TextBlockKind]: [kind: K, runs: InlineRun[], extra: TextBlockDetail[K]];
}[TextBlockKind];
type TextBlock = {
  [K in TextBlockKind]: { kind: K; text: string; runs: InlineRun[] } & TextBlockDetail[K];
}[TextBlockKind];
type ChartBlock = { kind: 'chart'; text: ''; figure: Element };
export type AnswerImageBlock = TextBlock | ChartBlock;

type ShapeStyle = {
  size: number;
  step: number;
  after: number;
  color: string;
  bold?: boolean;
  mono?: boolean;
};
type StyleSet = Record<'paragraph' | 'heading' | 'code' | 'table' | 'caption' | 'note', ShapeStyle>;
type Canvas = CanvasRenderingContext2D;
type Measure = (font: string, value: string) => number;
type Rectangle = (ctx: Canvas, color: string, x: number, y: number, w: number, h: number) => void;
type Paint = (ctx: Canvas, y: number) => boolean | void;
type Place = (height: number, paint: Paint) => boolean;
type PlacedPaint = { paint: Paint; y: number; isChart: boolean };
type MeasuredRun = InlineRun & { font: string; color: string; width: number };
type HorizontalGap = { text: ''; width: number };
type PaintedLine = readonly (MeasuredRun | HorizontalGap)[];
type PathFactory = typeof Path2D;
const drawBrandMark: typeof import('./brand-mark.mts').drawBrandMark = drawBrowserBrandMark;

// Render only the app-owned Markdown and chart DOM. No layout screenshots,
// HTML/SVG deserialization, network access or provider calls.
const fontFamily = '"PingFang SC","Microsoft YaHei","Noto Sans CJK SC",system-ui,sans-serif';
const width = 960,
  padding = 56,
  contentWidth = width - 2 * padding,
  maxHeight = 14000,
  footerHeight = 88;
const compactStyles: StyleSet = {
  paragraph: { size: 28, step: 41, after: 14, color: '#162b3d' },
  heading: { size: 34, step: 48, after: 14, color: '#112337', bold: true },
  code: { size: 24, step: 36, after: 16, color: '#1e3a50', mono: true },
  table: { size: 23, step: 33, after: 0, color: '#1e3a50' },
  caption: { size: 28, step: 39, after: 4, color: '#112337', bold: true },
  note: { size: 20, step: 29, after: 8, color: '#536b80' }
};
const styles: StyleSet = {
  paragraph: { ...compactStyles.paragraph, size: 34, step: 52, after: 26 },
  heading: { ...compactStyles.heading, size: 42, step: 58, after: 24 },
  code: { ...compactStyles.code, size: 28, step: 43, after: 24 },
  table: { ...compactStyles.table, size: 27, step: 40 },
  caption: { ...compactStyles.caption, size: 34, step: 48 },
  note: { ...compactStyles.note, size: 24, step: 35 }
};
function inline(node: AnswerNode, style: InlineFlags = {}): InlineRun[] {
  if (node.nodeType === 3) return [{ text: node.textContent ?? '', ...style }];
  const tag = node.tagName;
  if (tag === 'BR') return [{ text: '\n', ...style }];
  const next = {
    ...style,
    ...(tag === 'STRONG'
      ? { bold: true }
      : tag === 'EM'
        ? { italic: true }
        : tag === 'CODE'
          ? { mono: true }
          : tag === 'A'
            ? { link: true }
            : tag === 'DEL'
              ? { strike: true }
              : {})
  };
  return Array.from(node.childNodes ?? []).flatMap((child) => inline(child, next));
}
export function answerImageBlocks(
  articles: Iterable<Node>,
  charts: Iterable<Element> = []
): AnswerImageBlock[] {
  const rows: AnswerImageBlock[] = [],
    trusted = new Set(charts),
    seen = new Set<Element>();
  const addChart = (figure: Element) => {
    if (!trusted.has(figure) || seen.has(figure)) return;
    seen.add(figure);
    rows.push({ kind: 'chart', text: '', figure });
  };
  const push = (...[kind, runs, extra]: TextBlockInput) => {
    const text = runs.map((r) => r.text).join('');
    // The discriminator and required layout fields were checked together at each call site.
    if (text.trim() || kind === 'rule') rows.push({ kind, text, runs, ...extra } as TextBlock);
  };
  const visit = (node: AnswerNode, indent = 0, quote = 0): void => {
    if (
      node.tagName === 'SECTION' &&
      ['answer-chart-inline', 'answer-chart-overview'].includes(node.className ?? '')
    ) {
      // Only include figures already returned by the trusted chart renderer.
      for (const child of node.children ?? []) {
        if (trusted.has(child)) addChart(child);
        else if (node.className === 'answer-chart-overview' && child.tagName === 'H3')
          visit(child, indent, quote);
      }
      return;
    }
    const tag = node.tagName ?? '',
      meta = { indent, quote };
    if (/^H[1-6]$/.test(tag)) {
      push('heading', inline(node), { ...meta, level: Number(tag[1]) });
      return;
    }
    if (tag === 'PRE') {
      push('code', inline(node), meta);
      return;
    }
    if (tag === 'P' || node.nodeType === 3) {
      push('paragraph', inline(node), meta);
      return;
    }
    if (tag === 'HR') {
      push('rule', [], meta);
      return;
    }
    if (tag === 'TABLE') {
      const cells = Array.from((node as HTMLTableElement).rows, (row) =>
        Array.from(row.cells, (cell) => ({ runs: inline(cell), head: cell.tagName === 'TH' }))
      );
      if (cells.length)
        push(
          'table',
          cells.flatMap((row) => row.flatMap((cell) => cell.runs)),
          { ...meta, cells }
        );
      return;
    }
    if (tag === 'UL' || tag === 'OL') {
      let i = Number((node as HTMLOListElement).start) || 1;
      for (const item of (node as HTMLOListElement | HTMLUListElement).children) {
        const marker = tag === 'OL' ? i++ + '.' : '•';
        let pending: InlineRun[] = [],
          first = true;
        const flush = () => {
          if (!pending.length) return;
          push('paragraph', pending, { ...meta, indent: indent + 1, ...(first ? { marker } : {}) });
          pending = [];
          first = false;
        };
        for (const child of item.childNodes as NodeListOf<AnswerNode>) {
          if (['UL', 'OL', 'PRE', 'TABLE', 'BLOCKQUOTE', 'HR'].includes(child.tagName ?? '')) {
            flush();
            visit(child, indent + 1, quote);
            continue;
          }
          if (
            child.tagName === 'P' &&
            pending.length &&
            pending.some((r) => r.text.trim() && !/^\s*[☑☐]\s*$/.test(r.text))
          )
            flush();
          pending.push(...inline(child));
        }
        flush();
      }
      return;
    }
    for (const child of node.childNodes ?? [])
      visit(child, indent, quote + (tag === 'BLOCKQUOTE' ? 1 : 0));
  };
  for (const article of articles) visit(article);
  for (const figure of trusted) addChart(figure); // Unanchored figures follow the answer.
  return rows;
}
const segmenter =
  typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;
const graphemes = function* (value: string): Generator<string> {
  for (const s of segmenter ? segmenter.segment(value) : value)
    yield typeof s === 'string' ? s : s.segment;
};
function fontFor(style: ShapeStyle, run: InlineFlags): string {
  return (
    (run.italic ? 'italic ' : '') +
    (run.bold || style.bold ? '600 ' : '400 ') +
    style.size +
    'px ' +
    (run.mono || style.mono ? 'ui-monospace,monospace' : fontFamily)
  );
}
function wrapRuns(
  runs: readonly InlineRun[],
  maxWidth: number,
  measure: Measure,
  style: ShapeStyle
): MeasuredRun[][] {
  const lines: MeasuredRun[][] = [[]];
  let used = 0;
  const next = () => {
    lines.push([]);
    used = 0;
  };
  for (const run of runs) {
    const font = fontFor(style, run);
    const color = run.link ? '#225e8a' : style.color;
    for (const g of graphemes(run.text.replace(/\r\n?/g, '\n'))) {
      if (g === '\n') {
        next();
        continue;
      }
      const line = lines.at(-1)!,
        prev = line.at(-1);
      const same =
        prev?.font === font &&
        prev.color === color &&
        prev.link === run.link &&
        prev.strike === run.strike;
      const measured = measure(font, same ? prev.text + g : g),
        advance = measured - (same ? prev.width : 0);
      if (used && used + advance > maxWidth) {
        next();
        const w = measure(font, g);
        lines.at(-1)!.push({ ...run, font, color, text: g, width: w });
        used = w;
      } else if (same) {
        prev.text += g;
        prev.width = measured;
        used += advance;
      } else {
        line.push({ ...run, font, color, text: g, width: measured });
        used += measured;
      }
    }
  }
  return lines;
}
export function wrapAnswerImageText(
  value: string,
  maxWidth: number,
  measure: (text: string) => number
): string[] {
  return wrapRuns([{ text: value }], maxWidth, (_, v) => measure(v), styles.paragraph).map((line) =>
    line.map((run) => run.text).join('')
  );
}
const svgNS = 'http://www.w3.org/2000/svg';
function drawChartSvg(ctx: Canvas, svg: Element | undefined, Path: PathFactory | undefined) {
  // Draw only the fixed SVG primitives emitted by financial-chart-view; never
  // serialize markup or depend on blob/data image loading under the GUI CSP.
  if (svg?.namespaceURI !== svgNS || svg.getAttribute('viewBox') !== '0 0 640 320' || !Path)
    throw Error('CHART_IMAGE_UNAVAILABLE');
  const primitives = Array.from(svg.children).flatMap((node) =>
    node.namespaceURI === svgNS &&
    node.localName === 'g' &&
    node.getAttribute('class') === 'financial-chart-event'
      ? Array.from(node.children)
      : [node]
  );
  for (const node of primitives) {
    if (node.namespaceURI !== svgNS) continue;
    const attr = (k: string) => node.getAttribute(k),
      num = (k: string, fallback = 0) => (attr(k) === null ? fallback : Number(attr(k)));
    const tag = node.localName;
    if (attr('visibility') === 'hidden' || ['title', 'desc'].includes(tag)) continue;
    if (tag === 'text') {
      ctx.font = num('font-size', 12) + 'px ' + fontFamily;
      ctx.fillStyle = attr('fill') ?? '#293542';
      ctx.textAlign =
        attr('text-anchor') === 'middle'
          ? 'center'
          : attr('text-anchor') === 'end'
            ? 'right'
            : 'left';
      ctx.fillText(node.textContent!, num('x'), num('y'));
      continue;
    }
    const fill = attr('fill') ?? '#000',
      stroke = attr('stroke') ?? 'none';
    if ((fill === 'none' || fill === 'transparent') && stroke === 'none') continue;
    let d;
    if (tag === 'path') d = attr('d');
    else if (tag === 'line')
      d = 'M ' + num('x1') + ' ' + num('y1') + ' L ' + num('x2') + ' ' + num('y2');
    else if (tag === 'rect')
      d =
        'M ' +
        num('x') +
        ' ' +
        num('y') +
        ' h ' +
        num('width') +
        ' v ' +
        num('height') +
        ' h ' +
        -num('width') +
        ' Z';
    else if (tag === 'circle') {
      const x = num('cx'),
        y = num('cy'),
        r = num('r');
      d =
        'M ' +
        (x - r) +
        ' ' +
        y +
        ' a ' +
        r +
        ' ' +
        r +
        ' 0 1 0 ' +
        2 * r +
        ' 0 a ' +
        r +
        ' ' +
        r +
        ' 0 1 0 ' +
        -2 * r +
        ' 0';
    } else if (tag === 'polygon' || tag === 'polyline')
      d = 'M ' + attr('points') + (tag === 'polygon' ? ' Z' : '');
    else throw Error('CHART_IMAGE_UNAVAILABLE');
    const path = new Path(d!);
    if (!['line', 'polyline'].includes(tag) && fill !== 'none' && fill !== 'transparent') {
      ctx.fillStyle = fill;
      ctx.globalAlpha = num('fill-opacity', 1);
      ctx.fill(path);
      ctx.globalAlpha = 1;
    }
    if (stroke !== 'none') {
      const dash = attr('stroke-dasharray');
      if (dash === '4 3') ctx.setLineDash?.([4, 3]);
      ctx.strokeStyle = stroke;
      ctx.lineWidth = num('stroke-width', 1);
      ctx.stroke(path);
      if (dash === '4 3') ctx.setLineDash?.([]);
    }
  }
}
function appendChart(
  doc: Document,
  figure: Element,
  rect: Rectangle,
  place: Place,
  measure: Measure,
  styles: StyleSet
): boolean {
  const svg = Array.from(figure.children).find((node) => node.localName === 'svg');
  const caption = figure.querySelector('figcaption')?.textContent ?? '图表';
  // Keep static interpretation notes (including an offset axis baseline), not the live hover readout.
  const notes = Array.from(figure.children)
    .filter((node) => node.localName === 'p' && !node.hasAttribute('aria-live'))
    .map((node) => node.textContent)
    .filter((text): text is string => Boolean(text));
  const textLines = (text: string, style: ShapeStyle, maxWidth = contentWidth - 32) =>
    wrapRuns([{ text }], maxWidth, measure, style).map((line) => ({ line, style }));
  const headings = [
    ...textLines(caption, styles.caption),
    ...notes.flatMap((note) => textLines(note, styles.note))
  ];
  const legend = Array.from(figure.querySelectorAll('.financial-chart-legend > span'), (item) => ({
    color: item.querySelector('rect')?.getAttribute('fill') ?? '#536b80',
    label: item.textContent!
  }));
  const legends: { runs: (MeasuredRun | HorizontalGap)[]; width: number }[] = [];
  for (const { color, label } of legend) {
    const style = styles.note,
      font = fontFor(style, {});
    const swatchWidth = measure(font, '■ ');
    for (const line of textLines(label, style, contentWidth - 32 - swatchWidth).map(
      (o) => o.line
    )) {
      const runs = [{ text: '■ ', width: swatchWidth, font, color }, ...line];
      const last = legends.at(-1),
        span = runs.reduce((a, r) => a + r.width, 0);
      if (last && last.width + span + 18 < contentWidth - 32) {
        last.runs.push({ text: '', width: 18 }, ...runs);
        last.width += span + 18;
      } else legends.push({ runs, width: span });
    }
  }
  const ratio = (contentWidth - 32) / 640,
    plotHeight = Math.ceil(320 * ratio);
  const headingHeight = headings.reduce((n, h) => n + h.style.step, 0);
  const height = 32 + headingHeight + plotHeight + legends.length * styles.note.step;
  return place(height + 16, (ctx, y) => {
    try {
      const chart = doc.createElement('canvas');
      chart.width = contentWidth - 32;
      chart.height = plotHeight;
      const c = chart.getContext('2d');
      if (!c) return false;
      c.scale(ratio, ratio);
      drawChartSvg(c, svg, doc.defaultView?.Path2D);
      rect(ctx, '#e6edf4', padding, y, contentWidth, height);
      rect(ctx, '#fff', padding + 1, y + 1, contentWidth - 2, height - 2);
      let cursor = y + 12;
      for (const { line, style } of headings) {
        cursor += style.step;
        drawLine(ctx, line, padding + 16, cursor - 6);
      }
      ctx.drawImage(chart, padding + 16, cursor);
      cursor += plotHeight;
      for (const row of legends) {
        cursor += styles.note.step;
        drawLine(ctx, row.runs, padding + 16, cursor - 8);
      }
      return true;
    } catch {
      return false;
    }
  });
}
function hasVisibleText(run: MeasuredRun | HorizontalGap): run is MeasuredRun {
  return Boolean(run.text);
}
function drawLine(ctx: Canvas, line: PaintedLine, x: number, y: number) {
  ctx.textAlign = 'left';
  for (const run of line) {
    if (hasVisibleText(run)) {
      ctx.font = run.font;
      ctx.fillStyle = run.color;
      ctx.fillText(run.text, x, y);
      if (run.link || run.strike) ctx.fillRect(x, y + (run.strike ? -7 : 4), run.width, 1);
    }
    x += run.width;
  }
}
export function downloadAnswerImage(
  doc: Document,
  articles: Iterable<Node>,
  messageId: string,
  charts: Iterable<Element> = []
): Promise<void> {
  return paintAnswerImage(doc, answerImageBlocks(articles, charts), messageId, styles);
}
async function paintAnswerImage(
  doc: Document,
  blocks: readonly AnswerImageBlock[],
  messageId: string,
  styles: StyleSet
): Promise<void> {
  const roomy = styles !== compactStyles;
  if (!blocks.length) throw Error('EMPTY_ANSWER_IMAGE');
  if (blocks.reduce((sum, b) => sum + b.text.length, 0) > 40000)
    throw Error('ANSWER_IMAGE_TOO_LONG');
  const canvas = doc.createElement('canvas'),
    context = canvas.getContext('2d');
  if (!context) throw Error('ANSWER_IMAGE_UNAVAILABLE');
  let y = 126,
    omitted = 0;
  const draw: PlacedPaint[] = [],
    textLayouts = new Map<TextBlock, { height: number; paints: PlacedPaint[] }>();
  const rect: Rectangle = (ctx, color, x, y, w, h) => {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
  };
  const measure: Measure = (font, value) => {
    context.font = font;
    return context.measureText(value).width;
  };
  let remainingText = 0;
  const place = (height: number, paint: Paint, isChart = false): boolean => {
    if (y + height + remainingText + footerHeight + 33 > maxHeight) return false;
    draw.push({ paint, y, isChart });
    y += height;
    return true;
  };
  for (const b of blocks) {
    if (b.kind === 'chart') continue;
    const startY = y,
      start = draw.length;
    const inset = Math.min(b.indent * (roomy ? 42 : 34) + b.quote * 22, 224),
      x = padding + inset;
    const w = contentWidth - inset;
    let ok;
    if (b.kind === 'rule') ok = place(22, (ctx, y) => rect(ctx, '#dce6ef', x, y + 7, w, 2));
    else if (b.kind === 'table') {
      const columns = Math.max(...b.cells.map((row) => row.length)),
        cellWidth = w / columns,
        style = styles.table;
      ok = columns > 0 && cellWidth >= 28;
      for (const [i, row] of b.cells.entries()) {
        if (!ok) break;
        const cellPadding = roomy ? 12 : 10;
        const cells = row.map((cell) =>
          wrapRuns(cell.runs, cellWidth - 2 * cellPadding, measure, { ...style, bold: cell.head })
        );
        const h = Math.max(1, ...cells.map((c) => c.length)) * style.step + (roomy ? 24 : 18);
        ok = place(h, (ctx, y) => {
          const rowColor = row.every((cell) => cell.head)
            ? '#e7f0f7'
            : i % 2 === 0
              ? '#f3f7fb'
              : '#fff';
          rect(ctx, '#dce6ef', x, y, w, h);
          for (let j = 0; j < columns; j++) {
            const cx = x + j * cellWidth;
            rect(ctx, rowColor, cx + 1, y + 1, cellWidth - 1, h - 1);
            cells[j]?.forEach((line, k) =>
              drawLine(
                ctx,
                line,
                cx + cellPadding,
                y + style.size + (roomy ? 11 : 8) + k * style.step
              )
            );
          }
        });
      }
      if (ok) ok = place(roomy ? 28 : 18, () => {});
    } else {
      let style = styles[b.kind];
      if (b.kind === 'heading' && b.level > 2)
        style = {
          ...style,
          size: roomy ? (b.level === 3 ? 37 : 34) : b.level === 3 ? 30 : 27,
          step: roomy ? (b.level === 3 ? 52 : 48) : b.level === 3 ? 43 : 39
        };
      const insetCode = b.kind === 'code' ? 14 : 0;
      const lines = wrapRuns(b.runs, w - 2 * insetCode, measure, style);
      const h = lines.length * style.step + style.after;
      ok = place(h, (ctx, y) => {
        if (b.quote) rect(ctx, '#9fb8ce', x - 13, y, 3, h - 5);
        if (insetCode) rect(ctx, '#edf3f8', x, y, w, h - 5);
        if (b.kind === 'paragraph' && b.marker) {
          ctx.textAlign = 'right';
          ctx.font = fontFor(style, {});
          ctx.fillStyle = style.color;
          ctx.fillText(b.marker, x - 8, y + style.size);
        }
        lines.forEach((line, k) =>
          drawLine(ctx, line, x + insetCode, y + style.size + k * style.step)
        );
      });
    }
    if (!ok) {
      // Keep the existing canvas safety cap without regressing previously exportable long answers.
      if (roomy) return paintAnswerImage(doc, blocks, messageId, compactStyles);
      throw Error('ANSWER_IMAGE_TOO_LONG');
    }
    textLayouts.set(b, {
      height: y - startY,
      paints: draw.slice(start).map((p) => ({ ...p, y: p.y - startY }))
    });
  }
  // Reserve all text first. An oversized/unsupported chart must not displace
  // later paragraphs, and an unanchored chart must not jump ahead of text.
  remainingText = y - 126;
  y = 126;
  draw.length = 0;
  let chartCount = 0;
  for (const b of blocks) {
    if (b.kind === 'chart') {
      if (++chartCount > 16) {
        omitted++;
        continue;
      }
      try {
        if (!appendChart(doc, b.figure, rect, (h, p) => place(h, p, true), measure, styles)) {
          if (roomy) return paintAnswerImage(doc, blocks, messageId, compactStyles);
          omitted++;
        }
      } catch {
        omitted++;
      }
      continue;
    }
    // Every non-chart block has a layout unless the first pass already returned or threw.
    const layout = textLayouts.get(b)!;
    for (const paint of layout.paints) draw.push({ ...paint, y: y + paint.y });
    y += layout.height;
    remainingText -= layout.height;
  }
  const footerY = y + (chartCount ? 33 : 0);
  canvas.width = width;
  canvas.height = footerY + footerHeight;
  rect(context, '#fbfdff', 0, 0, width, canvas.height);
  rect(context, '#173249', 0, 0, width, 8);
  context.font = '600 ' + (roomy ? 36 : 29) + 'px ' + fontFamily;
  context.fillText('Open ETF Agent · 研究回答', padding, 65);
  rect(context, '#dce6ef', padding, 91, contentWidth, 1);
  for (const { paint, y, isChart } of draw) {
    if (paint(context, y) === false && isChart) omitted++;
  }
  if (omitted) {
    context.font = fontFor(styles.note, {});
    context.fillStyle = styles.note.color;
    context.textAlign = 'left';
    context.fillText('未能纳入 ' + omitted + ' 张图表，请在原回答中查看。', padding, footerY - 5);
  }
  rect(context, '#dce6ef', padding, footerY + 13, contentWidth, 1);
  context.font = '500 ' + (roomy ? 24 : 20) + 'px ' + fontFamily;
  context.fillStyle = '#536b80';
  context.textAlign = 'right';
  const watermark = '来自 open-etf-agent',
    right = width - padding;
  if (doc.defaultView?.Path2D)
    drawBrandMark(
      context,
      doc.defaultView.Path2D,
      right - context.measureText(watermark).width - 36,
      footerY + 27,
      28
    );
  context.fillText(watermark, right, footerY + 50);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw Error('ANSWER_IMAGE_UNAVAILABLE');
  const url = URL.createObjectURL(blob);
  const link = doc.createElement('a');
  link.href = url;
  link.download = 'etf-answer-' + String(messageId).replace(/[^A-Za-z0-9_-]/g, '_') + '.png';
  try {
    doc.body.append(link);
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

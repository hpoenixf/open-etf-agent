import {
  FINANCIAL_CHART_VIEW_LIMIT,
  chartDisplayKey
} from '../../research-project/control-policy.mts';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { CHART_COMPUTE_DATE_MODE, linkedChartComputeMode, chartComputeMode } from './compute.mts';
import { publicPdfNavigationQuery } from '../../web/public-pdf-navigation.mts';
import { sealDataset } from './input.mts';
import { compileFinancialChart, financialChartInputLimits } from './core.mts';

type JsonRecord = Record<string, unknown>;
type ChartCall = { id: string; name: string; arguments: unknown };
type ChartMessage =
  | { role: 'assistant'; calls?: readonly ChartCall[] }
  | { role: 'tool'; callId: string; result?: unknown }
  | { role: 'system' | 'developer' | 'user'; content?: unknown };
interface ChartRun {
  runId: string;
  snapshot: { messages: readonly ChartMessage[] };
}
interface ChartOptions {
  dateSafe?: boolean;
  linkedCells?: boolean;
  operatorText?: string;
}
interface Source {
  callId: string;
  ref: string;
  url: string;
  page: number;
  pdf: boolean;
  text: string;
}
interface Event {
  date: string;
  series: number;
  label: string;
  details?: string;
  ref?: string;
}
interface EventView {
  chart: string;
  keys: readonly string[];
  series: readonly { values: readonly unknown[] }[];
}
type EventBindingView = EventView & { integrity: string };
type FormulaValue = { value: number | unknown[]; sourceRefs?: unknown[] };
type Dictionary = Record<string, readonly string[]>;
const record = (o: unknown): o is JsonRecord =>
  o !== null && typeof o === 'object' && !Array.isArray(o);
const list = (value: unknown): value is unknown[] => Array.isArray(value);
const int = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value);
const field = (o: unknown, name: string) => (record(o) ? o[name] : undefined);

export const AGENT_CHART_SKILL = 'financial-chart-agent@1';
export const agentChartChoice = (x: unknown) => x === AGENT_CHART_SKILL || chartComputeMode(x);
export const AGENT_CHART_TOOL = 'render_financial_chart';
export const AGENT_CHART_GUIDANCE = readFileSync(
  new URL('../../owner-skills/financial-chart/SKILL.md', import.meta.url),
  'utf8'
).trim();
const eventGuidance = readFileSync(
  new URL('../../owner-skills/financial-chart/events.md', import.meta.url),
  'utf8'
).trim();
const dateGuidance = readFileSync(
  new URL('../../owner-skills/financial-chart/reporting-date.md', import.meta.url),
  'utf8'
).trim();
const linkedGuidance = readFileSync(
  new URL('../../owner-skills/financial-chart/linked-evidence.md', import.meta.url),
  'utf8'
).trim();
export const agentChartGuidance = (mode?: unknown) =>
  AGENT_CHART_GUIDANCE +
  '\n\n' +
  eventGuidance +
  (mode === CHART_COMPUTE_DATE_MODE || linkedChartComputeMode(mode) ? '\n\n' + dateGuidance : '') +
  (linkedChartComputeMode(mode) ? '\n\n' + linkedGuidance : '');
const renderDescription =
  'Render one validated numeric dataset using the Financial Chart Skill. Send the dataset; attach original same-run source quotations where available. View options are not arguments.';
const ha = (s: string) => createHash('sha256').update(s).digest('hex');
const exact = (o: unknown, fields: string): o is JsonRecord =>
  record(o) && Object.keys(o).sort().join(',') === fields;
function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
const refPattern = /^(?:WEB:[a-f0-9]{64}:[1-9][0-9]{0,2}|PDF:web-pdf-page:sha256:[a-f0-9]{64})$/;
const cellRefPattern = /^PDF:web-pdf-cell:sha256:[a-f0-9]{64}$/;
const clean = (s: string) => s.normalize('NFC').replace(/\s+/gu, ' ').trim();
const boundedQuote = (s: unknown): s is string =>
  typeof s === 'string' &&
  s.isWellFormed() &&
  Buffer.byteLength(s) >= 4 &&
  Buffer.byteLength(s) <= 460;
const names = {
  'financial-columns': ['bar', 'bar-chart', 'column', 'column-chart', '柱状图', '条形图'],
  'financial-trend': ['line', 'line-chart', 'trend', '折线图'],
  'financial-stacked': ['stacked-bar', 'stacked-column', 'stacked', '堆叠图', '堆叠柱状图'],
  'financial-share': ['pie', 'pie-chart', 'donut', 'doughnut', '饼图', '环形图'],
  'financial-heatmap': ['heatmap', 'heat-map', '热力图'],
  'financial-combo': ['combo', 'combo-bar-line', 'bar-line', '柱线联动图', '柱线组合图'],
  'financial-dual-combo': ['dual-axis-combo', '双轴柱线图'],
  'financial-dual-line': ['dual-axis-line', '双轴折线图'],
  'financial-stacked-area-line': ['stacked-area-line', '堆叠面积叠折线'],
  'financial-multi-line': ['multi-line', 'multiline', '多折线图'],
  'financial-area': ['area', 'area-chart', '折线面积图', '面积图'],
  'financial-ohlc': ['ohlc', 'candlestick', 'k-line', 'k线图']
};
const units = {
  CNY: ['人民币元', '元人民币', 'rmb'],
  'CNY million': [
    '百万元人民币',
    '人民币百万元',
    '百万元',
    'rmb million',
    'rmb in millions',
    'cny millions'
  ],
  'CNY 100 million': [
    '亿元人民币',
    '人民币亿元',
    '亿元',
    'rmb 100 million',
    'rmb hundred million',
    'cny hundred million',
    'CNY 100 million (亿元人民币)',
    'CNY 100 million(亿元人民币)'
  ],
  'CNY billion': [
    '十亿元人民币',
    '人民币十亿元',
    '十亿元',
    'rmb billion',
    'rmb in billions',
    'cny billions'
  ],
  USD: ['美元', 'us$'],
  'USD million': ['百万美元', '美元百万'],
  'USD billion': ['十亿美元', '美元十亿'],
  HKD: ['港元', '港币'],
  'HKD million': ['百万港元', '港元百万'],
  'HKD billion': ['十亿港元', '港元十亿'],
  'CNY/share': ['元/股', '人民币元/股', 'rmb/share'],
  'USD/share': ['美元/股'],
  'HKD/share': ['港元/股'],
  '%': ['percent', '百分比', '百分数', '％'],
  x: ['倍'],
  count: ['数量', '个', '项']
};
const explicitAxisUnits = {
  ...units,
  tonne: ['吨', 'tonnes'],
  'thousand tonnes': ['千吨'],
  'million tonnes': ['百万吨'],
  barrel: ['桶', 'barrels'],
  'USD/barrel': ['美元/桶']
};
const norm = (s: unknown) =>
  typeof s === 'string'
    ? s
        .normalize('NFKC')
        .trim()
        .toLowerCase()
        .replace(/[_\s]+/g, ' ')
    : '';
const choose = (entries: Dictionary, raw: unknown) =>
  Object.entries(entries).find(([a, b]) => [a, ...b].some((v) => norm(v) === norm(raw)))?.[0];
const hints = {
  CHART_KIND_UNSUPPORTED:
    'Use financial-columns for bars, financial-share for pie, or choose a listed kind.',
  CHART_UNIT_UNSUPPORTED:
    'Use one shared unit. Do not mix money and percentages; make two separate charts.',
  CHART_DUAL_UNIT_UNSUPPORTED:
    'Specify a supported unit for each series: left series match dataset.unit, right series has its own unit.',
  CHART_DATA_INVALID:
    'Use one as-of date (YYYY-MM-DD), labels and matching finite arrays; use null for missing data. Pie needs percentages; date-axis charts need ISO dates.'
};
const unavailable = (reason: keyof typeof hints = 'CHART_DATA_INVALID') => ({
  schemaVersion: 'agent-financial-chart@1',
  status: 'unavailable' as const,
  reason,
  hint: hints[reason]
});
const sourceKinds: Dictionary = {
  public_web_read: ['public-web-page@1', 'public-web-page@2'],
  public_web_continue: ['public-web-page@2'],
  public_web_linked_pdf_page: ['web-pdf-original-page']
};
function originalSources(messages: readonly ChartMessage[], linkedCells: boolean) {
  const calls = new Map<string, ChartCall>(),
    sources = new Map<string, Source>(),
    seen = new Set<string>(),
    duplicates = new Set<string>();
  for (const m of messages) {
    if (m.role === 'assistant')
      for (const c of m.calls ?? []) {
        if (calls.has(c.id)) duplicates.add(c.id);
        else calls.set(c.id, c);
      }
    if (m.role !== 'tool') continue;
    if (seen.has(m.callId)) {
      duplicates.add(m.callId);
      continue;
    }
    seen.add(m.callId);
    const c = calls.get(m.callId),
      r = m.result,
      v = field(r, 'value');
    if (
      !c ||
      !record(r) ||
      !record(v) ||
      !Object.hasOwn(sourceKinds, c.name) ||
      typeof v.kind !== 'string' ||
      !(
        sourceKinds[c.name].includes(v?.kind) ||
        (linkedCells &&
          c.name === 'public_web_linked_pdf_page' &&
          v?.kind === 'web-pdf-original-cell@1')
      ) ||
      r.callId !== c.id ||
      r.status !== 'succeeded' ||
      r.dispatched !== true ||
      (r.effective && !isDeepStrictEqual(r.effective, c)) ||
      typeof v.text !== 'string' ||
      !int(v.page) ||
      v.page < 1 ||
      typeof v.url !== 'string'
    )
      continue;
    const pdf = c.name === 'public_web_linked_pdf_page';
    const ref = pdf ? 'PDF:' + v.sourceRef : 'WEB:' + v.manifestSha256 + ':' + v.page;
    if (
      !(refPattern.test(ref) || (linkedCells && cellRefPattern.test(ref))) ||
      ha(v.text) !== (pdf ? v.sha256 : v.textSha256)
    )
      continue;
    let url: URL;
    try {
      url = new URL(v.url);
    } catch {
      continue;
    }
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.hash ||
      (url.search && !(linkedCells && pdf && publicPdfNavigationQuery(url)))
    )
      continue;
    if (pdf) url.hash = 'page=' + v.page;
    if (!sources.has(ref))
      sources.set(ref, {
        callId: c.id,
        ref,
        url: url.href,
        page: v.page,
        pdf,
        text: clean(v.text)
      });
  }
  for (const [ref, s] of sources) if (duplicates.has(s.callId)) sources.delete(ref);
  return sources;
}
function containsNumeric(quote: string, value: number) {
  // Match a numeric token, never a substring of a larger amount or date.
  const nums = [
    ...quote.matchAll(
      /(?<![\p{L}\p{N}.,])(?:\([0-9][0-9,.]*\)|[+\-]?[0-9][0-9,.]*)(?![\p{L}\p{N}.,])/gu
    )
  ];
  return nums.some(([n]) => Number(n.replaceAll(',', '').replace(/^\((.*)\)$/, '-$1')) === value);
}
function provePoint(
  source: Source,
  q: unknown,
  unit: unknown,
  series: unknown,
  key: unknown,
  value: unknown,
  unitDictionary: Dictionary = units
) {
  if (
    !boundedQuote(q) ||
    typeof value !== 'number' ||
    typeof unit !== 'string' ||
    typeof series !== 'string' ||
    typeof key !== 'string'
  )
    return false;
  const quote = clean(q),
    lower = quote.toLowerCase();
  // Deliberately strict. Exact same-passage metric, period, unit and a single
  // numeric observation; more complex tables may still be shown as unverified.
  const has = (s: string) => lower.includes(clean(s).toLowerCase());
  const unitFound =
    [unit, ...(unitDictionary[unit] ?? [])].some((u) => has(u)) &&
    !Object.entries(unitDictionary).some(
      ([u, aliases]) =>
        u !== unit && [u, ...aliases].some((x) => clean(x).length > clean(unit).length && has(x))
    );
  const tokens =
    quote
      .replace(clean(key), '')
      .match(/(?<![\p{L}\p{N}.,])(?:\([0-9][0-9,.]*\)|[+\-]?[0-9][0-9,.]*)(?![\p{L}\p{N}.,])/gu) ??
    [];
  return (
    source.text.includes(quote) &&
    has(series) &&
    has(key) &&
    unitFound &&
    tokens.length === 1 &&
    containsNumeric(tokens[0], value)
  );
}
const shortMonths = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec'
];
const fullMonths = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December'
];
function observedDate(date: unknown, body: unknown) {
  if (typeof body !== 'string' || typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date))
    return false;
  const [y, m, d] = date.split('-'),
    day = String(Number(d)),
    month = String(Number(m));
  const i = Number(m) - 1;
  const forms = [
    date,
    y + '年' + month + '月' + day + '日',
    y + '年' + m + '月' + d + '日',
    ...[shortMonths[i], fullMonths[i]]
      .filter(Boolean)
      .flatMap((n) => [n + ' ' + day + ', ' + y, day + ' ' + n + ' ' + y])
  ];
  const text = clean(body).toLowerCase();
  return forms.some((f) => {
    const x = f.toLowerCase();
    let offset = text.indexOf(x);
    while (offset >= 0) {
      if (!/[0-9]/.test(text[offset - 1] ?? '') && !/[0-9]/.test(text[offset + x.length] ?? ''))
        return true;
      offset = text.indexOf(x, offset + 1);
    }
    return false;
  });
}
const eventText = (v: unknown, max: number): v is string =>
  typeof v === 'string' &&
  v.isWellFormed() &&
  v.trim().length > 0 &&
  v.length <= max &&
  !/[\p{C}]/u.test(v);
function chartEvents(
  input: unknown,
  view: EventView,
  candidates: ReadonlyMap<string, Source>,
  operatorText: string | undefined,
  refs: Set<string>
): Event[] {
  if (
    !list(input) ||
    input.length > 12 ||
    ![
      'line',
      'multi-line',
      'area',
      'candlestick',
      'combo',
      'dual-line',
      'dual-combo',
      'stacked-area-line'
    ].includes(view.chart)
  )
    return [];
  const found = new Map<string, Event>();
  for (const e of input) {
    if (
      !record(e) ||
      ![
        'date,label',
        'date,label,series',
        'date,details,label',
        'date,details,label,series',
        'date,label,quote,ref',
        'date,label,quote,ref,series',
        'date,details,label,quote,ref',
        'date,details,label,quote,ref,series'
      ].includes(Object.keys(e).sort().join(',')) ||
      typeof e.date !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(e.date) ||
      !eventText(e.label, 60) ||
      (e.details !== undefined && !eventText(e.details, 180))
    )
      continue;
    const { date, label: rawLabel, details } = e;
    const i = view.keys.indexOf(date),
      series = e.series ?? 0;
    if (!int(series) || series < 0 || series >= view.series.length) continue;
    const ts = Date.parse(e.date);
    if (!Number.isFinite(ts) || new Date(ts).toISOString().slice(0, 10) !== e.date) continue;
    if (view.chart === 'combo') {
      if (i < 0 || view.series[series].values[i] == null) continue;
    } else if (e.date < view.keys[0] || e.date > view.keys[view.keys.length - 1]) continue;
    let source: string | undefined;
    // A date elsewhere in a list must not be attached to another event.
    const hasEvent = (body: unknown) =>
      typeof body === 'string' &&
      body
        .split(/[\r\n;；。！？]|(?<=\.)\s+/u)
        .some((record) => observedDate(date, record) && clean(record).includes(clean(rawLabel))) &&
      (typeof details !== 'string' || clean(body).includes(clean(details)));
    if (e.ref !== undefined || e.quote !== undefined) {
      const ref = e.ref;
      const doc = typeof ref === 'string' && candidates.get(ref);
      if (
        typeof ref !== 'string' ||
        !doc ||
        !boundedQuote(e.quote) ||
        !doc.text.includes(clean(e.quote)) ||
        !hasEvent(e.quote) ||
        (!refs.has(ref) && refs.size >= 7)
      )
        continue;
      source = ref;
    } else if (!hasEvent(operatorText)) continue;
    const label = clean(rawLabel),
      id = e.date + ':' + series + ':' + label;
    if (found.has(id) || found.size >= 6) continue;
    if (source) refs.add(source);
    found.set(id, {
      date: e.date,
      series,
      label,
      ...(typeof details === 'string' ? { details: clean(details) } : {}),
      ...(source ? { ref: source } : {})
    });
  }
  return [...found.values()].sort(
    (a, b) => a.date.localeCompare(b.date) || a.series - b.series || a.label.localeCompare(b.label)
  );
}
// Supplied-data chart tools use frozen numeric receipts rather than the agent
// chart schema. Bind only explicit event clauses outside code blocks to those
// already-verified views. This never treats model prose as operator evidence.
export function addExplicitOperatorChartEvents<View extends EventBindingView>(
  view: View,
  operatorText: unknown
) {
  if (typeof operatorText !== 'string' || Buffer.byteLength(operatorText) > 12000) return view;
  const prose = operatorText
    .split(/\r?\n/)
    .reduce(
      (state, line) => {
        if (/^\s*```/.test(line)) {
          state.inFence = !state.inFence;
          return state;
        }
        if (!state.inFence) state.lines.push(line);
        return state;
      },
      { inFence: false, lines: [] as string[] }
    )
    .lines.join('\n');
  const commands =
    /(?:^|[。；;！？\n]\s*|[，,]\s*)(?:请\s*)?(?:标出|标注|标记)\s*(\d{4}-\d{2}-\d{2})\s*(?:的\s*)?[「“]([^」”\r\n]{1,60})[」”](?=$|[，,。；;！？\r\n])/gmu;
  const requested = Array.from(prose.matchAll(commands), (m) => ({ date: m[1], label: m[2] }));
  const events = chartEvents(requested, view, new Map(), prose, new Set());
  return events.length
    ? { ...view, events, integrity: ha(JSON.stringify([view.integrity, events])) }
    : view;
}
function computedSeries(messages: readonly ChartMessage[], id: string): FormulaValue | null {
  const groups = messages
    .filter((m) => m.role === 'assistant')
    .flatMap((m) => m.calls ?? [])
    .filter((c) => c.id === id);
  const replies = messages.filter(
    (m): m is Extract<ChartMessage, { role: 'tool' }> => m.role === 'tool' && m.callId === id
  );
  if (groups.length !== 1 || replies.length !== 1 || groups[0].name !== 'compute_chart_formula')
    return null;
  const r = replies[0].result,
    v = field(r, 'value');
  return record(r) &&
    record(v) &&
    r.status === 'succeeded' &&
    r.dispatched === true &&
    r.callId === id &&
    (!r.effective || isDeepStrictEqual(r.effective, groups[0])) &&
    (!r.original || isDeepStrictEqual(r.original, groups[0])) &&
    v?.schemaVersion === 'chart-formula@1' &&
    v.status === 'computed' &&
    v.provenance === 'computed-unverified' &&
    (list(v.value) || typeof v.value === 'number')
    ? { value: v.value, ...(list(v.sourceRefs) ? { sourceRefs: v.sourceRefs } : {}) }
    : null;
}
async function makeProjection(
  args: unknown,
  run: ChartRun,
  callId: string,
  messages: readonly ChartMessage[],
  { dateSafe = false, linkedCells = false, operatorText }: ChartOptions = {}
) {
  const absent = unavailable();
  if (
    !record(args) ||
    !['dataset', 'dataset,evidence', 'dataset,events', 'dataset,events,evidence'].some((keys) =>
      exact(args, keys)
    )
  )
    return absent;
  if (args.evidence !== undefined && (!list(args.evidence) || args.evidence.length > 64))
    return absent;
  try {
    if (!exact(args.dataset, 'asOf,keys,kind,series,unit')) return absent;
    let kind = choose(names, args.dataset.kind);
    if (!kind) return unavailable('CHART_KIND_UNSUPPORTED');
    const dual = financialChartInputLimits(kind)?.dual === true;
    const unitDictionary = dual ? explicitAxisUnits : units;
    const unit = choose(unitDictionary, args.dataset.unit);
    if (!unit) return unavailable(dual ? 'CHART_DUAL_UNIT_UNSUPPORTED' : 'CHART_UNIT_UNSUPPORTED');
    // A common display shorthand can preserve category order without guessing
    // calendar dates for fiscal quarters. Explicit canonical time plots stay strict.
    if (
      kind === 'financial-trend' &&
      norm(args.dataset.kind) !== kind &&
      list(args.dataset.keys) &&
      args.dataset.keys.some((k) => typeof k === 'string' && !/^\d{4}-\d{2}-\d{2}$/.test(k))
    )
      kind = 'financial-columns';
    if (!list(args.dataset.series) || !list(args.dataset.keys)) return absent;
    const keys = args.dataset.keys;
    const d: JsonRecord & { kind: string; unit: string; series: unknown[]; asOf: unknown } = {
      ...args.dataset,
      asOf: args.dataset.asOf,
      kind,
      unit,
      series: dual
        ? args.dataset.series.map((s) => {
            const perSeries = choose(unitDictionary, field(s, 'unit'));
            if (!perSeries) fail('CHART_DUAL_UNIT_UNSUPPORTED');
            return { ...(record(s) ? s : {}), unit: perSeries };
          })
        : args.dataset.series
    };
    const candidates = originalSources(messages, linkedCells);
    const refs = new Set<string>(),
      verified = new Set<string>(),
      derived = new Set<number>();
    if (linkedCells) {
      d.series = d.series.map((series, i) => {
        if (!record(series) || !Object.hasOwn(series, 'formulaCallId')) return series;
        if (
          !exact(series, dual ? 'formulaCallId,label,unit' : 'formulaCallId,label') ||
          typeof series.formulaCallId !== 'string'
        )
          fail('CHART_DATA_INVALID');
        const result = computedSeries(messages, series.formulaCallId);
        if (!result) fail('CHART_DATA_INVALID');
        for (const ref of result.sourceRefs ?? [])
          if (
            typeof ref === 'string' &&
            cellRefPattern.test(ref) &&
            candidates.has(ref) &&
            refs.size < 7
          )
            refs.add(ref);
        derived.add(i);
        return {
          label: series.label,
          ...(dual ? { unit: series.unit } : {}),
          values: Array.isArray(result.value) ? result.value : [result.value]
        };
      });
    }
    for (const e of args.evidence ?? []) {
      if (typeof e === 'string') {
        if (
          (refPattern.test(e) || (linkedCells && cellRefPattern.test(e))) &&
          candidates.has(e) &&
          refs.size < 7
        )
          refs.add(e);
        continue;
      }
      if (
        !exact(e, 'key,quote,ref,series') ||
        typeof e.ref !== 'string' ||
        !refPattern.test(e.ref) ||
        !boundedQuote(e.quote) ||
        !int(e.key) ||
        !int(e.series) ||
        e.key < 0 ||
        e.key >= keys.length ||
        e.series < 0 ||
        e.series >= d.series.length
      )
        continue;
      const doc = candidates.get(e.ref);
      if (doc?.text.includes(clean(e.quote)) && (refs.has(e.ref) || refs.size < 7)) {
        refs.add(e.ref);
        const series = d.series[e.series];
        const values = field(series, 'values');
        if (
          !derived.has(e.series) &&
          list(values) &&
          provePoint(
            doc,
            e.quote,
            dual ? field(series, 'unit') : d.unit,
            field(series, 'label'),
            keys[e.key],
            values[e.key],
            unitDictionary
          )
        )
          verified.add(e.series + ':' + e.key);
      }
    }
    if (
      dateSafe &&
      d.asOf !== null &&
      !observedDate(d.asOf, operatorText) &&
      ![...refs].some((ref) => observedDate(d.asOf, candidates.get(ref)?.text))
    )
      d.asOf = null;
    const present = d.series.reduce<number>((n, s) => {
      const values = field(s, 'values');
      if (!list(values)) fail('CHART_DATA_INVALID');
      return n + values.filter((x) => x !== null).length;
    }, 0);
    const x = sealDataset(d, run.runId, {
      modelCallId: callId,
      sourceRefs: [...refs],
      sourceChecked: refs.size > 0 && present === verified.size,
      allowUndatedModelCategory: dateSafe
    });
    const lookup = ({ receiptId }: { receiptId: string }) =>
      x.receipts.find((r) => r.receiptId === receiptId) ?? null;
    const spec = await compileFinancialChart({
      runId: run.runId,
      selection: { kind: x.kind, receiptIds: x.receipts.map((r) => r.receiptId) },
      readCommittedEvidence: lookup
    });
    const { schemaVersion: _schemaVersion, runId: _runId, sha256, ...view } = spec;
    const events = chartEvents(args.events, view, candidates, operatorText, refs);
    return {
      schemaVersion: 'agent-financial-chart@1',
      status: 'saved' as const,
      view: {
        schemaVersion: 'financial-chart-view@1',
        ...view,
        ...(events.length ? { events } : {}),
        integrity: events.length ? ha(JSON.stringify([sha256, events])) : sha256,
        sources: [...refs].map((ref) => {
          const source = candidates.get(ref);
          if (!source) fail('CHART_DATA_INVALID');
          const { url, page, pdf } = source;
          return { ref, url, page, pdf };
        })
      }
    };
  } catch (e) {
    return field(e, 'code') === 'CHART_DUAL_UNIT_UNSUPPORTED'
      ? unavailable('CHART_DUAL_UNIT_UNSUPPORTED')
      : absent;
  }
}
type JsonSchema = {
  type?: string;
  description?: string;
  additionalProperties?: boolean;
  required?: string[];
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  anyOf?: JsonSchema[];
  enum?: string[];
  maxItems?: number;
  maxLength?: number;
  minimum?: number;
  pattern?: string;
};
const shape = {
  type: 'object',
  additionalProperties: false,
  required: ['dataset'],
  properties: {
    dataset: {
      type: 'object',
      additionalProperties: false,
      required: ['kind', 'asOf', 'unit', 'keys', 'series'],
      properties: {
        kind: {
          type: 'string',
          enum: Object.keys(names),
          description:
            'financial-columns (bar), financial-share (pie), financial-stacked, financial-trend, financial-combo, financial-dual-combo, financial-dual-line, financial-stacked-area-line, financial-multi-line, financial-area, financial-heatmap, financial-ohlc.'
        },
        asOf: {
          type: 'string',
          description: 'YYYY-MM-DD cutoff for the data.'
        } satisfies JsonSchema as JsonSchema,
        unit: {
          type: 'string',
          description:
            'Common unit for ordinary charts; left-axis unit for explicit dual-axis charts. Use the actual units, never convert implicitly.'
        },
        keys: { type: 'array', items: { type: 'string' } },
        series: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['label', 'values'],
            properties: {
              label: { type: 'string' },
              unit: {
                type: 'string',
                description:
                  'Required on every series only for explicitly dual-axis chart kinds. Left series first, right series last.'
              },
              values: {
                type: 'array',
                items: {
                  anyOf: [
                    { type: 'number' },
                    { type: 'null' },
                    {
                      type: 'object',
                      additionalProperties: false,
                      required: ['open', 'high', 'low', 'close'],
                      properties: {
                        open: { type: 'number' },
                        high: { type: 'number' },
                        low: { type: 'number' },
                        close: { type: 'number' }
                      }
                    }
                  ]
                }
              }
            }
          } satisfies JsonSchema as JsonSchema
        }
      }
    },
    events: {
      type: 'array',
      maxItems: 6,
      description:
        'Optional exact plotted observations with a sourced or explicitly user-supplied event. No nearest-date inference.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['date', 'label'],
        properties: {
          date: {
            type: 'string',
            pattern: '^\\d{4}-\\d{2}-\\d{2}$',
            description: 'Exact existing plotted YYYY-MM-DD key, never guess a trading day.'
          },
          label: {
            type: 'string',
            maxLength: 60,
            description: 'Short exact event phrase from source or operator.'
          },
          details: {
            type: 'string',
            maxLength: 180,
            description: 'Optional exact longer event phrase.'
          },
          series: {
            type: 'integer',
            minimum: 0,
            description: 'Zero-based series carrying the anchor; defaults to the first series.'
          },
          ref: {
            type: 'string',
            description:
              'Original same-run WEB or PDF source reference. Required with quote when not explicitly supplied by the operator.'
          },
          quote: {
            type: 'string',
            maxLength: 460,
            description:
              'Exact retained source passage containing date, label and optional details.'
          }
        }
      }
    },
    evidence: {
      type: 'array',
      description:
        'Usually an array of exact citation references from this run. Optional point-level proofs are more specific.',
      items: {
        anyOf: [
          { type: 'string', description: 'WEB:<manifestSha256>:<page> or PDF:<sourceRef>' },
          {
            type: 'object',
            additionalProperties: false,
            required: ['series', 'key', 'ref', 'quote'],
            properties: {
              series: { type: 'integer' },
              key: { type: 'integer' },
              ref: {
                type: 'string',
                description:
                  'Exact WEB or PDF citation reference from a previously committed original read in this run, without brackets.'
              },
              quote: {
                type: 'string',
                description:
                  'Exact source passage for this point, no invented wording. Indexes are zero-based.'
              }
            }
          }
        ]
      }
    }
  }
};
const dateSafeShape = structuredClone(shape);
dateSafeShape.properties.dataset.properties.asOf = {
  anyOf: [{ type: 'string' }, { type: 'null' }],
  description:
    'Use the exact source-backed YYYY-MM-DD cutoff. Use null when a category chart has no known cutoff. Do not guess.'
};
const linkedShape = structuredClone(dateSafeShape);
const item = linkedShape.properties.dataset.properties.series.items;
linkedShape.properties.dataset.properties.series.items = {
  anyOf: [
    item,
    {
      type: 'object',
      additionalProperties: false,
      required: ['formulaCallId', 'label'],
      properties: {
        formulaCallId: {
          type: 'string',
          description: 'Call ID of a previously completed compute_chart_formula in this Run.'
        },
        label: { type: 'string' },
        unit: { type: 'string' }
      }
    }
  ]
};
interface OpenChartOptions extends ChartOptions {
  readRun: () => ChartRun | Promise<ChartRun>;
}
export function openAgentChart({
  readRun,
  dateSafe = false,
  linkedCells = false,
  operatorText
}: OpenChartOptions) {
  const project = async (args: unknown, callId: string) => {
    const r = await readRun(),
      ms = r.snapshot.messages;
    const at = ms.findIndex((m) => m.role === 'assistant' && m.calls?.some((c) => c.id === callId));
    return makeProjection(args, r, callId, at < 0 ? [] : ms.slice(0, at), {
      dateSafe,
      linkedCells,
      operatorText
    });
  };
  return {
    name: AGENT_CHART_TOOL,
    recoveryVersion: linkedCells
      ? 'owner-agent-financial-chart@3'
      : dateSafe
        ? 'owner-agent-financial-chart@2'
        : 'owner-agent-financial-chart@1',
    description: renderDescription,
    parameters: linkedCells ? linkedShape : dateSafe ? dateSafeShape : shape,
    validate(args: unknown) {
      if (!args || Buffer.byteLength(JSON.stringify(args)) > 28000) fail('CHART_DATA_INVALID');
    },
    execute: (args: unknown, { callId }: { callId: string }) => project(args, callId),
    reconcile: (args: unknown, { callId }: { callId: string }) => project(args, callId),
    async verifyResult(value: unknown, { call }: { call: ChartCall }) {
      if (!isDeepStrictEqual(value, await project(call.arguments, call.id)))
        fail('CHART_RESULT_CHANGED');
    }
  };
}
type ProjectedView = Extract<
  Awaited<ReturnType<typeof makeProjection>>,
  { status: 'saved' }
>['view'];
export async function readAgentChartViews(
  run: ChartRun,
  options?: ChartOptions
): Promise<ProjectedView[]> {
  const calls = new Map<string, { c: ChartCall; at: number }>(),
    seen = new Set<string>(),
    verified = new Map<string, ProjectedView>(),
    dup = new Set<string>(),
    messages = run.snapshot.messages;
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === 'assistant')
      for (const c of m.calls ?? []) {
        if (calls.has(c.id)) dup.add(c.id);
        else calls.set(c.id, { c, at: i });
      }
    if (m.role !== 'tool') continue;
    if (seen.has(m.callId)) {
      dup.add(m.callId);
      continue;
    }
    seen.add(m.callId);
    const selected = calls.get(m.callId),
      c = selected?.c,
      r = m.result;
    if (
      !selected ||
      c?.name !== AGENT_CHART_TOOL ||
      !record(r) ||
      r.callId !== c.id ||
      r.status !== 'succeeded' ||
      r.dispatched !== true ||
      field(r.value, 'status') !== 'saved' ||
      (r.effective && !isDeepStrictEqual(r.effective, c))
    )
      continue;
    const v = await makeProjection(c.arguments, run, c.id, messages.slice(0, selected.at), options);
    if (v.status === 'saved' && isDeepStrictEqual(v, r.value)) verified.set(c.id, v.view);
  }
  const shown = new Map<string, ProjectedView>();
  for (const [id, view] of verified)
    if (!dup.has(id)) {
      const key = chartDisplayKey(view);
      if (key === null) continue;
      const prior = shown.get(key);
      if (
        !prior ||
        (prior.provenance !== 'document-reported' && view.provenance === 'document-reported')
      )
        shown.set(key, view);
    }
  return [...shown.values()].slice(0, FINANCIAL_CHART_VIEW_LIMIT);
}

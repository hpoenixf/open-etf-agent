import { createHash } from 'node:crypto';
import { isProxy } from 'node:util/types';

export const CHART_TOOL_NAME = 'build_financial_chart';
const CHART_SCHEMA = 'financial-chart@1';
const WIRE_SCHEMA = 'financial-chart-view@1';
type ChartKind =
  | 'line'
  | 'bar'
  | 'pie'
  | 'stacked'
  | 'heatmap'
  | 'combo'
  | 'dual-combo'
  | 'dual-line'
  | 'stacked-area-line'
  | 'multi-line'
  | 'area'
  | 'candlestick';
type Dimension = 'date' | 'fund' | 'holding' | 'category';
type Provenance =
  'synthetic' | 'provider-reported' | 'document-reported' | 'agent-supplied' | 'user-supplied';
interface Profile {
  chart: ChartKind;
  title: string;
  units: readonly string[];
  bases: readonly string[];
  dim: Dimension;
  dual?: true;
}
interface Ohlc {
  open: number;
  high: number;
  low: number;
  close: number;
}
type ChartValue = number | Ohlc | null;
type EvidenceRequest = { runId: string; receiptId: string };
interface ChartOptions {
  runId: string;
  readCommittedEvidence: (request: EvidenceRequest) => unknown;
}
interface ViewOptions extends ChartOptions {
  callId: string;
  readCommittedChartResult: (request: { runId: string; callId: string }) => unknown;
}
const record = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const array = (v: unknown): v is unknown[] => Array.isArray(v);
const canonical = (v: unknown): unknown =>
  array(v)
    ? v.map(canonical)
    : record(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, canonical(v[k])])
        )
      : v;
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
const maxPoints = 180,
  maxSeries = 4,
  maxBars = 24,
  maxHeatmap = 12;
const bounds = (p: Profile) =>
  p.chart === 'heatmap'
    ? { minSeries: 2, maxSeries: maxHeatmap, minPoints: 2, maxPoints: maxHeatmap }
    : p.chart === 'combo'
      ? { minSeries: 2, maxSeries: 2, minPoints: 2, maxPoints: maxBars }
      : p.chart === 'dual-combo' || p.chart === 'dual-line'
        ? { minSeries: 2, maxSeries: 2, minPoints: 2, maxPoints }
        : p.chart === 'stacked-area-line'
          ? { minSeries: 3, maxSeries, minPoints: 2, maxPoints }
          : p.chart === 'area'
            ? { minSeries: 1, maxSeries: 1, minPoints: 2, maxPoints }
            : p.chart === 'multi-line'
              ? { minSeries: 2, maxSeries, minPoints: 2, maxPoints }
              : {
                  minSeries: 1,
                  maxSeries:
                    ['line', 'stacked'].includes(p.chart) || p === profiles['financial-columns']
                      ? maxSeries
                      : 1,
                  minPoints: 1,
                  maxPoints: p.dim === 'date' ? maxPoints : maxBars
                };
const string = (v: unknown, r: RegExp): v is string => typeof v === 'string' && r.test(v);
const id = (v: unknown): v is string => string(v, /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/);
const day = (v: unknown): v is string =>
  string(v, /^\d{4}-\d{2}-\d{2}$/) &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString().slice(0, 10) === v;
const label = (v: unknown): v is string =>
  typeof v === 'string' &&
  v.trim().length > 0 &&
  Buffer.byteLength(v) <= 120 &&
  !/[\p{C}]/u.test(v);
const safeObject = (v: unknown): v is Record<string, unknown> =>
  record(v) && !isProxy(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v));
const exact = (v: unknown, keys: readonly string[]): v is Record<string, unknown> =>
  safeObject(v) &&
  Object.keys(v).sort().join(',') === [...keys].sort().join(',') &&
  keys.every((k) => {
    const slot = Object.getOwnPropertyDescriptor(v, k);
    return slot !== undefined && Object.hasOwn(slot, 'value');
  });
const list = (v: unknown, max: number): v is unknown[] =>
  array(v) &&
  !isProxy(v) &&
  v.length > 0 &&
  v.length <= max &&
  Object.keys(v).length === v.length &&
  Array.from({ length: v.length }, (_, i) => Object.getOwnPropertyDescriptor(v, i)).every(
    (d) => d && Object.hasOwn(d, 'value')
  );
const digest = (v: unknown) => string(v, /^[a-f0-9]{64}$/);
const rcp = (v: unknown): v is string => string(v, /^chart-evidence:sha256:[a-f0-9]{64}$/);
const originReceipt = (v: unknown): v is string =>
  string(v, /^(?:result|calculation|artifact|typed-source):sha256:[a-f0-9]{64}$/);

const financialMoneyUnits = [
  'CNY',
  'CNY million',
  'CNY 100 million',
  'CNY billion',
  'HKD',
  'HKD million',
  'HKD billion',
  'USD',
  'USD million',
  'USD billion'
];
const comparableUnits = [...financialMoneyUnits, '%', 'x', 'count'];
export const financialDualUnits = Object.freeze([
  ...comparableUnits,
  'tonne',
  'thousand tonnes',
  'million tonnes',
  'barrel',
  'USD/barrel'
]);
const profiles: Readonly<Record<string, Profile>> = {
  'exchange-close-line': {
    chart: 'line',
    title: '场内基金未复权日收盘价',
    units: ['exchange-price-unit'],
    bases: ['exchange-daily-close-unadjusted'],
    dim: 'date'
  },
  'nav-series': {
    chart: 'line',
    title: '单位净值走势',
    units: ['CNY/unit', 'USD/unit', 'HKD/unit'],
    bases: ['fund-nav-per-unit'],
    dim: 'date'
  },
  'return-comparison': {
    chart: 'bar',
    title: '同口径收益率',
    units: ['%'],
    bases: ['total-return', 'price-return'],
    dim: 'fund'
  },
  'expense-comparison': {
    chart: 'bar',
    title: '同口径费率',
    units: ['%'],
    bases: ['annual-expense-ratio'],
    dim: 'fund'
  },
  'holdings-weight': {
    chart: 'bar',
    title: '已披露持仓权重',
    units: ['%'],
    bases: ['percent-of-fund-net-assets'],
    dim: 'holding'
  },
  'holdings-pie': {
    chart: 'pie',
    title: '已披露持仓占比',
    units: ['%'],
    bases: ['percent-of-fund-net-assets'],
    dim: 'holding'
  },
  'financial-trend': {
    chart: 'line',
    title: '财务指标走势',
    units: [...financialMoneyUnits, '%', 'x', 'count'],
    bases: ['user-supplied'],
    dim: 'date'
  },
  'financial-columns': {
    chart: 'bar',
    title: '财务指标对比',
    units: [...financialMoneyUnits, '%', 'x', 'count'],
    bases: ['user-supplied'],
    dim: 'category'
  },
  'financial-stacked': {
    chart: 'stacked',
    title: '财务指标分项贡献',
    units: [...financialMoneyUnits, '%', 'count'],
    bases: ['user-supplied'],
    dim: 'category'
  },
  'financial-share': {
    chart: 'pie',
    title: '财务构成占比',
    units: ['%'],
    bases: ['user-supplied'],
    dim: 'category'
  },
  'financial-heatmap': {
    chart: 'heatmap',
    title: '二维指标热力图',
    units: comparableUnits,
    bases: ['user-supplied'],
    dim: 'category'
  },
  'financial-combo': {
    chart: 'combo',
    title: '同口径柱线组合',
    units: comparableUnits,
    bases: ['user-supplied'],
    dim: 'category'
  },
  'financial-dual-combo': {
    chart: 'dual-combo',
    title: '双轴柱线走势',
    units: financialDualUnits,
    bases: ['user-supplied'],
    dim: 'date',
    dual: true
  },
  'financial-dual-line': {
    chart: 'dual-line',
    title: '双轴折线走势',
    units: financialDualUnits,
    bases: ['user-supplied'],
    dim: 'date',
    dual: true
  },
  'financial-stacked-area-line': {
    chart: 'stacked-area-line',
    title: '堆叠面积与占比走势',
    units: financialDualUnits,
    bases: ['user-supplied'],
    dim: 'date',
    dual: true
  },
  'financial-multi-line': {
    chart: 'multi-line',
    title: '多指标走势对比',
    units: comparableUnits,
    bases: ['user-supplied'],
    dim: 'date'
  },
  'financial-area': {
    chart: 'area',
    title: '指标面积走势',
    units: comparableUnits,
    bases: ['user-supplied'],
    dim: 'date'
  },
  'financial-ohlc': {
    chart: 'candlestick',
    title: '用户提供的开盘、最高、最低、收盘',
    units: ['CNY/share', 'USD/share', 'HKD/share'],
    bases: ['user-supplied'],
    dim: 'date'
  },
  'ohlc-candlestick': {
    chart: 'candlestick',
    title: '日开盘、最高、最低、收盘',
    units: ['CNY/share', 'USD/share', 'HKD/share'],
    bases: ['exchange-daily-ohlc-unadjusted', 'exchange-daily-ohlc-adjusted'],
    dim: 'date'
  }
};
export function financialChartInputLimits(kind: unknown) {
  const p = typeof kind === 'string' && Object.hasOwn(profiles, kind) ? profiles[kind] : null;
  return p?.bases.includes('user-supplied')
    ? { ...bounds(p), dimension: p.dim, ...(p.dual ? { dual: true } : {}) }
    : null;
}
function request(v: unknown) {
  if (
    !exact(v, ['kind', 'receiptIds']) ||
    typeof v.kind !== 'string' ||
    !Object.hasOwn(profiles, v.kind) ||
    !list(v.receiptIds, maxHeatmap) ||
    !v.receiptIds.every(rcp) ||
    new Set(v.receiptIds).size !== v.receiptIds.length
  )
    fail('CHART_REQUEST_INVALID');
  const { minSeries, maxSeries } = bounds(profiles[v.kind]);
  if (v.receiptIds.length < minSeries || v.receiptIds.length > maxSeries)
    fail('CHART_REQUEST_INVALID');
  return { kind: v.kind, receiptIds: [...v.receiptIds] };
}

function positivePrice(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 1e9;
}
function ohlc(value: unknown): value is Ohlc {
  if (!exact(value, ['open', 'high', 'low', 'close'])) return false;
  const { open, high, low, close } = value;
  return (
    positivePrice(open) &&
    positivePrice(high) &&
    positivePrice(low) &&
    positivePrice(close) &&
    low <= Math.min(open, close) &&
    high >= Math.max(open, close)
  );
}
function range(metric: string, n: unknown): n is Exclude<ChartValue, null> {
  if (profiles[metric].chart === 'candlestick') return ohlc(n);
  return (
    typeof n === 'number' &&
    Number.isFinite(n) &&
    (metric.startsWith('financial-') && metric !== 'financial-share'
      ? Math.abs(n) <= 1e9
      : ['nav-series', 'exchange-close-line'].includes(metric)
        ? n > 0 && n <= 1e9
        : metric === 'return-comparison'
          ? n >= -100 && n <= 1e6
          : n >= 0 && n <= 100)
  );
}

// Normalized source receipt must come from a trusted typed ToolResult reader.
// The digest binds exact normalized numeric rows, dimensions and provenance;
// this is not a signature. Untrusted model text must never reach this seam.
function normalizeEvidence(data: unknown) {
  const keys = [
    'schemaVersion',
    'runId',
    'toolCallId',
    'metric',
    'unit',
    'basis',
    'dimension',
    'asOf',
    'periodStart',
    'label',
    'provenance',
    'originReceiptIds',
    'rows'
  ];
  if (
    !exact(data, keys) ||
    data.schemaVersion !== 'chart-typed-evidence@1' ||
    !id(data.runId) ||
    !id(data.toolCallId) ||
    typeof data.metric !== 'string' ||
    !Object.hasOwn(profiles, data.metric)
  )
    fail('CHART_EVIDENCE_INVALID');
  const p = profiles[data.metric];
  const {
    runId,
    toolCallId,
    metric,
    schemaVersion,
    unit,
    basis,
    dimension,
    asOf,
    periodStart,
    label: caption,
    provenance,
    originReceiptIds
  } = data;
  const modelBasis =
    p.bases.includes('user-supplied') && (basis === 'agent-supplied' || basis === 'source-checked');
  if (
    typeof unit !== 'string' ||
    !p.units.includes(unit) ||
    typeof basis !== 'string' ||
    (!p.bases.includes(basis) && !modelBasis) ||
    dimension !== p.dim ||
    !(
      day(asOf) ||
      (asOf === null && p.dim === 'category' && (data.provenance === 'user-supplied' || modelBasis))
    ) ||
    !label(caption) ||
    (data.metric === 'return-comparison'
      ? !day(periodStart) || asOf === null || periodStart >= asOf
      : periodStart !== null) ||
    !(modelBasis
      ? data.provenance ===
        (data.basis === 'source-checked' ? 'document-reported' : 'agent-supplied')
      : p.bases.includes('user-supplied')
        ? data.provenance === 'user-supplied'
        : provenance === 'synthetic' ||
          provenance === 'provider-reported' ||
          provenance === 'document-reported') ||
    !list(originReceiptIds, 8) ||
    !originReceiptIds.every(originReceipt) ||
    new Set(originReceiptIds).size !== originReceiptIds.length ||
    !list(data.rows, bounds(p).maxPoints)
  )
    fail('CHART_EVIDENCE_INVALID');
  const rows = data.rows.map((item) => {
    if (
      !exact(item, ['key', 'value']) ||
      typeof item.key !== 'string' ||
      !(p.dim === 'date' ? day(item.key) && asOf !== null && item.key <= asOf : label(item.key)) ||
      !(item.value === null || range(metric, item.value))
    )
      fail('CHART_EVIDENCE_INVALID');
    const raw = item.value;
    let value: ChartValue;
    if (p.chart === 'candlestick' && raw !== null) {
      if (!ohlc(raw)) fail('CHART_EVIDENCE_INVALID');
      const { open, high, low, close } = raw;
      value = { open, high, low, close };
    } else value = Object.is(raw, -0) ? 0 : raw;
    return { key: item.key, value };
  });
  if (new Set(rows.map((x) => x.key)).size !== rows.length || !rows.some((x) => x.value !== null))
    fail('CHART_EVIDENCE_INVALID');
  if (p.dim === 'date' && rows.some((row, i) => i > 0 && row.key <= rows[i - 1].key))
    fail('CHART_EVIDENCE_INVALID');
  // This order is the existing evidence wire order and enters the receipt digest.
  const observedProvenance = provenance as Provenance; // narrowed by the validated basis/provenance pairs
  return {
    schemaVersion,
    runId,
    toolCallId,
    metric,
    unit,
    basis,
    dimension,
    asOf,
    periodStart,
    label: caption,
    provenance: observedProvenance,
    originReceiptIds,
    rows
  };
}
export function sealFinancialChartEvidence(source: unknown) {
  const data = normalizeEvidence(source);
  return { receiptId: 'chart-evidence:sha256:' + hash(JSON.stringify(data)), data };
}
export async function compileFinancialChart({
  runId,
  selection,
  readCommittedEvidence
}: ChartOptions & { selection: unknown }) {
  if (!id(runId) || typeof readCommittedEvidence !== 'function') fail('CHART_EVIDENCE_REQUIRED');
  const wanted = request(selection),
    records: ReturnType<typeof sealFinancialChartEvidence>[] = [];
  for (const receiptId of wanted.receiptIds) {
    const original = await readCommittedEvidence({ runId, receiptId });
    if (!record(original) || original.status !== 'succeeded' || original.receiptId !== receiptId)
      fail('CHART_UNVERIFIED_SOURCE');
    const { data, receiptId: recomputed } = sealFinancialChartEvidence(original.data);
    if (
      recomputed !== receiptId ||
      data.runId !== runId ||
      data.metric !== wanted.kind ||
      data.toolCallId !== original.toolCallId
    )
      fail('CHART_UNVERIFIED_SOURCE');
    records.push({ receiptId, data });
  }
  const first = records[0].data;
  const axis = profiles[wanted.kind];
  const comparable: (keyof typeof first)[] = [
    'basis',
    'dimension',
    'asOf',
    'periodStart',
    'provenance',
    ...(axis.dual ? [] : (['unit'] as const))
  ];
  if (records.some(({ data }) => comparable.some((k) => data[k] !== first[k])))
    fail('CHART_NONCOMPARABLE');
  const right = records[records.length - 1].data,
    stackArea = axis.chart === 'stacked-area-line';
  if (
    axis.dual &&
    (right.unit === first.unit || records.slice(0, -1).some(({ data }) => data.unit !== first.unit))
  )
    fail('CHART_NONCOMPARABLE');
  if (
    stackArea &&
    (first.unit === '%' ||
      right.unit !== '%' ||
      right.rows.some(
        (r) => r.value !== null && (typeof r.value !== 'number' || r.value < 0 || r.value > 100)
      ) ||
      records
        .slice(0, -1)
        .some(({ data }) =>
          data.rows.some((r) => r.value !== null && (typeof r.value !== 'number' || r.value < 0))
        ))
  )
    fail('CHART_NONCOMPARABLE');
  if (new Set(records.map((x) => x.data.label)).size !== records.length)
    fail('CHART_NONCOMPARABLE');
  const keys =
    axis.dim === 'date'
      ? [...new Set(records.flatMap(({ data }) => data.rows.map((r) => r.key)))].sort()
      : first.rows.map((r) => r.key);
  const { minPoints, maxPoints: pointLimit } = bounds(axis);
  if (keys.length < minPoints || keys.length > pointLimit) fail('CHART_POINT_LIMIT');
  if (
    wanted.kind.startsWith('financial-') &&
    (axis.dim !== 'date' || axis.dual) &&
    records.some(({ data }) => JSON.stringify(data.rows.map((r) => r.key)) !== JSON.stringify(keys))
  )
    fail('CHART_NONCOMPARABLE');
  const series = records.map(({ receiptId, data }, i) => {
    const index = new Map(data.rows.map(({ key, value }) => [key, value]));
    return {
      label: data.label,
      receiptId,
      originReceiptIds: [...data.originReceiptIds],
      values: keys.map((k) => index.get(k) ?? null),
      ...(axis.chart === 'combo' ? { mark: i === 0 ? 'bar' : 'line' } : {}),
      ...(axis.dual
        ? {
            axis: i === records.length - 1 ? 'right' : 'left',
            unit: data.unit,
            mark:
              i === records.length - 1 || axis.chart === 'dual-line'
                ? 'line'
                : stackArea
                  ? 'area'
                  : 'bar'
          }
        : {})
    };
  });
  if (
    stackArea &&
    !keys.some(
      (_, j) =>
        j > 0 && series.slice(0, -1).every((s) => s.values[j] !== null && s.values[j - 1] !== null)
    )
  )
    fail('CHART_NONCOMPARABLE');
  let coverage;
  if (axis.chart === 'pie') {
    const values = series[0].values;
    const total = values.reduce<number>((sum, x) => {
      if (x === null) return sum;
      if (typeof x !== 'number') fail('CHART_EVIDENCE_INVALID');
      return sum + x;
    }, 0);
    if (total <= 0 || total > 100 + 1e-9 || (total >= 100 - 1e-9 && values.includes(null)))
      fail('CHART_PIE_COVERAGE');
    coverage = {
      total: 100,
      remainder: Math.max(0, 100 - total),
      remainderLabel: '未列出或未核实'
    };
  }
  const spec = {
    schemaVersion: CHART_SCHEMA,
    runId,
    kind: wanted.kind,
    chart: axis.chart,
    title: axis.title,
    dimension: axis.dim,
    unit: first.unit,
    basis: first.basis,
    asOf: first.asOf,
    periodStart: first.periodStart,
    provenance: first.provenance,
    keys,
    series,
    ...(axis.dual ? { axes: { left: { unit: first.unit }, right: { unit: right.unit } } } : {}),
    ...(coverage ? { coverage } : {})
  };
  return { ...spec, sha256: hash(JSON.stringify(spec)) };
}

// Tool registrations can use this descriptor, but must supply the same
// Run's committed typed-evidence reader, not a model-controlled loader.
export function createFinancialChartSkill({ runId, readCommittedEvidence }: ChartOptions) {
  if (!id(runId) || typeof readCommittedEvidence !== 'function') fail('CHART_EVIDENCE_REQUIRED');
  return {
    name: CHART_TOOL_NAME,
    description:
      'Produce a financial chart only from original verified typed receipt IDs previously obtained in this Run. Do not pass values, labels, dates, or citations. ETF exchange close is not fund NAV.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['kind', 'receiptIds'],
      properties: {
        kind: { type: 'string', enum: Object.keys(profiles) },
        receiptIds: {
          type: 'array',
          minItems: 1,
          maxItems: maxHeatmap,
          uniqueItems: true,
          items: { type: 'string', pattern: '^chart-evidence:sha256:[a-f0-9]{64}$' }
        }
      }
    },
    validate: request,
    execute: (selection: unknown) =>
      compileFinancialChart({ runId, selection, readCommittedEvidence })
  };
}

// The view reader must obtain this record from accepted ToolResult storage
// for the selected original Run. A prose/code-block parse or a raw timeline
// event is not an accepted value source.
export async function projectFinancialChart({
  runId,
  callId,
  readCommittedChartResult,
  readCommittedEvidence
}: ViewOptions) {
  if (!id(runId) || !id(callId) || typeof readCommittedChartResult !== 'function')
    fail('CHART_RESULT_REQUIRED');
  const result = await readCommittedChartResult({ runId, callId });
  const spec = record(result) ? result.value : undefined;
  if (
    !record(result) ||
    result.runId !== runId ||
    result.callId !== callId ||
    result.name !== CHART_TOOL_NAME ||
    result.status !== 'succeeded' ||
    result.dispatched !== true ||
    !safeObject(spec) ||
    spec.schemaVersion !== CHART_SCHEMA ||
    spec.runId !== runId ||
    !digest(spec.sha256) ||
    !list(spec.series, maxHeatmap)
  )
    fail('CHART_RESULT_NOT_ACCEPTED');
  // Selection comes from the checked native effective ToolCall intent, not
  // from values found in an answer or interpreted from source text.
  const expected = await compileFinancialChart({
    runId,
    selection: result.arguments,
    readCommittedEvidence
  });
  if (JSON.stringify(canonical(spec)) !== JSON.stringify(canonical(expected)))
    fail('CHART_RESULT_CHANGED');
  const { schemaVersion: _, runId: __, sha256, ...view } = expected;
  return { schemaVersion: WIRE_SCHEMA, ...view, integrity: sha256 };
}

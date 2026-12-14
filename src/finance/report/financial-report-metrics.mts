import { isDeepStrictEqual } from 'node:util';
import { sha256 } from '../../artifacts/source.mts';
import {
  digest,
  fail as failEvidence,
  keys,
  label as checkLabel,
  plain,
  validId as checkId,
  validHash,
  period as verifyPeriod
} from './financial-report-evidence.mjs';

import {
  applyFinancialAdjustment,
  compareFinancialPeriods,
  financialNumberTokens,
  financialScale,
  FINANCIAL_ARITHMETIC,
  normalizeFinancialNumber,
  parseFinancialNumber
} from './financial-numbers.mts';

export {
  FINANCIAL_ARITHMETIC,
  financialUnits,
  parseFinancialNumber
} from './financial-numbers.mts';

const fail: (code: string) => never = failEvidence as (code: string) => never;
type RecordValue = Record<string, unknown>;
interface ReportingPeriod {
  start: string;
  end: string;
  kind: string;
  label: string;
}
interface Page {
  text: string;
  sourceRef: string;
  sha256: string;
  readOutcome: unknown;
}
interface Cell {
  text: string;
  at: unknown;
}
interface Table {
  caption: string;
  headers: readonly string[];
  unit: string;
  rows: readonly { label: string; cells: readonly Cell[] }[];
}
export interface FinancialDisclosureSource {
  recordSha256: string;
  record: {
    originalSha256: string;
    evidenceSha256: string;
    disclosure: { id: string; company: string; period: ReportingPeriod; [field: string]: unknown };
  };
  evidence: { pages: readonly Page[]; tables: readonly (readonly Table[])[] };
}
type DisclosureMap = ReadonlyMap<string, FinancialDisclosureSource>;
type Section = {
  id: string;
  title: string;
  metricIds: string[];
  comparisonIds: string[];
  chart: boolean;
};
type Plan = {
  schemaVersion: 'financial-report-plan@1';
  id: string;
  title: string;
  disclosures: string[];
  metrics: unknown[];
  adjustments: unknown[];
  comparisons: unknown[];
  sections: Section[];
  sourcePins?: Record<string, string>;
};
type Money = number | null;
type EvidenceContext = ReturnType<typeof evidenceContext>;
type Selection =
  | {
      kind: 'missing';
      reason: string;
      pages: readonly { page: number; sha256: string; readOutcome: unknown }[];
    }
  | { kind: 'line-token' | 'glyph-span' | 'table-cell'; page: number; [field: string]: unknown };
interface Adjustment {
  operation: 'add' | 'subtract' | 'divide';
  sourceMetricId: string;
  adjustmentMetricIds: string[];
  operandReceiptIds: string[];
  explanation: string;
}

interface MetricBase {
  id: string;
  label: string;
  concept: string;
  company: string;
  disclosureId: string;
  disclosureRecordSha256: string;
  originalSha256: string;
  period: ReportingPeriod;
  basis: string;
  scope: string;
  measurementBasis: string;
  value: Money;
  unit: string;
  receiptId: string;
  missing: string | null;
  evidence: EvidenceContext[];
}
type Metric = MetricBase &
  (
    | {
        schemaVersion: 'financial-metric@1';
        raw: string | null;
        reportedValue: Money;
        reportedUnit: string;
        normalization: { factor: number; formula: string };
        selection: Selection;
        adjustment?: never;
      }
    | {
        schemaVersion: 'financial-adjusted-metric@1';
        raw: null;
        reportedValue: null;
        reportedUnit: null;
        selection: null;
        adjustment: Adjustment;
        normalization?: never;
      }
  );
type Metrics = Map<string, Metric>;
function record(value: unknown): value is RecordValue {
  return plain(value);
}
function exact(
  value: unknown,
  required: string[],
  optional: string[] = []
): asserts value is RecordValue {
  keys(value, required, optional);
}
const validId = (value: unknown): value is string => checkId(value);
const label = (value: unknown, max?: number): value is string => checkLabel(value, max);
const period = (value: unknown): ReportingPeriod => verifyPeriod(value) as ReportingPeriod;
const list = (value: unknown): value is unknown[] => Array.isArray(value);
const int = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value);

const missingCodes = new Set([
  'not-disclosed',
  'not-reported-for-period',
  'no-text-layer',
  'ambiguous',
  'unreadable'
]);
function requiredId(id: unknown): string {
  if (!validId(id)) fail('FINANCIAL_DISCLOSURE_NOT_SELECTED');
  return id;
}
function sourceAt(disclosures: DisclosureMap, id: unknown) {
  const source = validId(id) ? disclosures.get(id) : undefined;
  if (!source) fail('FINANCIAL_DISCLOSURE_NOT_SELECTED');
  return source;
}
function pageAt(source: FinancialDisclosureSource, number: unknown) {
  if (!int(number) || number < 1 || number > source.evidence.pages.length)
    fail('FINANCIAL_PAGE_NOT_FOUND');
  return source.evidence.pages[number - 1];
}

export function evidenceContext(disclosures: DisclosureMap, input: unknown) {
  exact(input, ['disclosureId', 'page', 'fromLine', 'toLine']);
  const disclosureId = requiredId(input.disclosureId);
  const source = sourceAt(disclosures, disclosureId),
    page = pageAt(source, input.page);
  const pageNumber = input.page;
  if (!int(pageNumber)) fail('FINANCIAL_PAGE_NOT_FOUND');
  const lines = page.text.split('\n');
  if (
    !int(input.fromLine) ||
    !int(input.toLine) ||
    input.fromLine < 1 ||
    input.toLine < input.fromLine ||
    input.toLine > lines.length ||
    input.toLine - input.fromLine > 100
  )
    fail('FINANCIAL_CONTEXT_RANGE');
  const text = lines.slice(input.fromLine - 1, input.toLine).join('\n');
  if (Buffer.byteLength(text) > 8192) fail('FINANCIAL_CONTEXT_RANGE');
  if (!text.trim()) fail('FINANCIAL_CONTEXT_NO_TEXT');
  return {
    disclosureId,
    originalSha256: source.record.originalSha256,
    page: pageNumber,
    fromLine: input.fromLine,
    toLine: input.toLine,
    sourceRef: page.sourceRef,
    pageSha256: page.sha256,
    text,
    sha256: sha256(text)
  };
}
function contexts(disclosures: DisclosureMap, input: unknown) {
  if (!list(input) || !input.length || input.length > 12) fail('FINANCIAL_CONTEXT_REQUIRED');
  return input.map((value) => evidenceContext(disclosures, value));
}

export function extractFinancialMetric(
  disclosures: DisclosureMap,
  input: unknown
): Extract<Metric, { schemaVersion: 'financial-metric@1' }> {
  exact(input, ['id', 'label', 'concept', 'disclosureId', 'selector', 'interpretation']);
  if (!validId(input.id) || !validId(input.concept) || !label(input.label))
    fail('FINANCIAL_METRIC_ID');
  const source = sourceAt(disclosures, input.disclosureId),
    descriptor = source.record.disclosure;
  const interpretation = input.interpretation;
  exact(interpretation, [
    'unit',
    'normalizedUnit',
    'basis',
    'scope',
    'measurementBasis',
    'period',
    'evidence'
  ]);
  const factor = financialScale(interpretation.unit, interpretation.normalizedUnit);
  if (
    factor === null ||
    typeof interpretation.unit !== 'string' ||
    typeof interpretation.normalizedUnit !== 'string' ||
    !label(interpretation.basis) ||
    !label(interpretation.scope) ||
    !label(interpretation.measurementBasis)
  )
    fail('FINANCIAL_UNIT_OR_BASIS');
  const reportingPeriod = period(interpretation.period);
  if (reportingPeriod.end > descriptor.period.end) fail('FINANCIAL_PERIOD_NOT_IN_DISCLOSURE');
  const support =
    record(input.selector) &&
    input.selector.kind === 'missing' &&
    list(interpretation.evidence) &&
    interpretation.evidence.length === 0
      ? []
      : contexts(disclosures, interpretation.evidence);
  if (support.some((e) => e.disclosureId !== input.disclosureId))
    fail('FINANCIAL_INTERPRETATION_SOURCE');
  const selector = input.selector;
  let raw: string | null = null,
    value: Money = null,
    selection: Selection | undefined,
    missing: string | null = null;
  if (record(selector) && selector.kind === 'missing') {
    exact(selector, ['kind', 'reason', 'pages']);
    if (
      typeof selector.reason !== 'string' ||
      !missingCodes.has(selector.reason) ||
      !list(selector.pages) ||
      !selector.pages.length ||
      selector.pages.length > 16 ||
      new Set(selector.pages).size !== selector.pages.length
    )
      fail('FINANCIAL_MISSING_REASON');
    for (const number of selector.pages) {
      const page = pageAt(source, number);
      if (selector.reason === 'no-text-layer' && page.text.trim()) fail('FINANCIAL_MISSING_REASON');
    }
    missing = selector.reason;
    selection = {
      kind: 'missing',
      reason: selector.reason,
      pages: selector.pages.map((number) => {
        const page = pageAt(source, number);
        if (!int(number)) fail('FINANCIAL_PAGE_NOT_FOUND');
        return { page: number, sha256: page.sha256, readOutcome: page.readOutcome };
      })
    };
  } else if (record(selector) && selector.kind === 'line-token') {
    exact(selector, ['kind', 'page', 'line', 'token']);
    const pageNumber = selector.page;
    const page = pageAt(source, pageNumber),
      lines = page.text.split('\n');
    if (!int(pageNumber)) fail('FINANCIAL_PAGE_NOT_FOUND');
    const { line, token } = selector;
    if (!int(line) || line < 1 || line > lines.length || !int(token) || token < 1 || token > 32)
      fail('FINANCIAL_SELECTOR_RANGE');
    if (!page.text.trim()) {
      missing = 'no-text-layer';
    } else {
      const found = financialNumberTokens(lines[line - 1]);
      if (token > found.length) fail('FINANCIAL_TOKEN_NOT_FOUND');
      raw = found[token - 1];
      value = parseFinancialNumber(raw);
      missing = value === null ? 'not-disclosed' : null;
    }
    selection = {
      ...selector,
      kind: 'line-token',
      page: pageNumber,
      raw,
      lineText: lines[line - 1],
      pageSha256: page.sha256,
      sourceRef: page.sourceRef
    };
    if (!support.some((e) => e.page === selector.page && e.fromLine <= line && e.toLine >= line))
      fail('FINANCIAL_VALUE_CONTEXT_REQUIRED');
  } else if (record(selector) && selector.kind === 'glyph-span') {
    exact(selector, ['kind', 'page', 'fromLine', 'toLine']);
    const pageNumber = selector.page;
    const page = pageAt(source, pageNumber),
      lines = page.text.split('\n');
    if (!int(pageNumber)) fail('FINANCIAL_PAGE_NOT_FOUND');
    const { fromLine, toLine } = selector;
    if (
      !int(fromLine) ||
      !int(toLine) ||
      fromLine < 1 ||
      toLine < fromLine ||
      toLine > lines.length ||
      toLine - fromLine > 24
    )
      fail('FINANCIAL_SELECTOR_RANGE');
    const items = lines.slice(fromLine - 1, toLine);
    // Some native PDFs emit one glyph per parser item. This is an explicit
    // selection of the whole numeric span, never a changed PDF reading order.
    if (items.some((text) => text.length !== 1 || !/[0-9.,()$¥￥%+\-]/u.test(text)))
      fail('FINANCIAL_GLYPH_SELECTION');
    const boundary = (text: unknown) =>
      typeof text === 'string' && text.length === 1 && /[0-9.,()%+\-]/u.test(text);
    if (boundary(lines[fromLine - 2]) || boundary(lines[toLine])) fail('FINANCIAL_GLYPH_BOUNDARY');
    raw = items.join('');
    value = parseFinancialNumber(raw);
    missing = value === null ? 'not-disclosed' : null;
    selection = {
      ...selector,
      kind: 'glyph-span',
      page: pageNumber,
      raw,
      projection: 'concatenate-selected-glyph-items@1',
      originalItems: items,
      pageSha256: page.sha256,
      sourceRef: page.sourceRef
    };
    if (
      !support.some((e) => e.page === selector.page && e.fromLine <= fromLine && e.toLine >= toLine)
    )
      fail('FINANCIAL_VALUE_CONTEXT_REQUIRED');
  } else if (record(selector) && selector.kind === 'table-cell') {
    exact(selector, ['kind', 'page', 'table', 'row', 'column']);
    const page = pageAt(source, selector.page);
    const indexes = [selector.page, selector.table, selector.row, selector.column] as const;
    const [pageNumber, tableNumber, rowNumber, columnNumber] = indexes;
    if (
      !int(pageNumber) ||
      !int(tableNumber) ||
      !int(rowNumber) ||
      !int(columnNumber) ||
      tableNumber < 1 ||
      rowNumber < 1 ||
      columnNumber < 1
    )
      fail('FINANCIAL_SELECTOR_RANGE');
    const table = source.evidence.tables[pageNumber - 1]?.[tableNumber - 1];
    const row = table?.rows?.[rowNumber - 1],
      cell = row?.cells?.[columnNumber - 1];
    if (!table || !row || !cell) fail('FINANCIAL_CELL_NOT_FOUND');
    raw = cell.text;
    value = parseFinancialNumber(raw);
    missing = value === null ? 'not-disclosed' : null;
    selection = {
      ...selector,
      kind: 'table-cell',
      page: pageNumber,
      raw,
      caption: table.caption,
      rowLabel: row.label,
      header: table.headers[columnNumber - 1],
      tableUnit: table.unit,
      at: cell.at,
      pageSha256: page.sha256,
      sourceRef: page.sourceRef
    };
  } else fail('FINANCIAL_SELECTOR_KIND');
  const normalizedValue = normalizeFinancialNumber(value, factor);
  const body = {
    schemaVersion: 'financial-metric@1' as const,
    id: input.id,
    label: input.label,
    concept: input.concept,
    company: descriptor.company,
    disclosureId: descriptor.id,
    disclosureRecordSha256: source.recordSha256,
    originalSha256: source.record.originalSha256,
    period: reportingPeriod,
    basis: interpretation.basis,
    scope: interpretation.scope,
    measurementBasis: interpretation.measurementBasis,
    raw,
    reportedValue: value,
    reportedUnit: interpretation.unit,
    value: normalizedValue,
    unit: interpretation.normalizedUnit,
    normalization: { factor, formula: 'reportedValue * factor' },
    missing,
    selection,
    evidence: support,
    interpretationStatus: 'explicit-operator-selection; accounting meaning requires human review',
    arithmetic: FINANCIAL_ARITHMETIC
  };
  return { ...body, receiptId: 'financial-metric:sha256:' + digest(body) };
}

function samePeriod(left: { period: ReportingPeriod }, right: { period: ReportingPeriod }) {
  return isDeepStrictEqual(left.period, right.period);
}
function adjustment(
  disclosures: DisclosureMap,
  metrics: Metrics,
  input: unknown
): Extract<Metric, { schemaVersion: 'financial-adjusted-metric@1' }> {
  exact(input, [
    'id',
    'label',
    'sourceMetricId',
    'adjustmentMetricIds',
    'operation',
    'targetBasis',
    'targetMeasurementBasis',
    'explanation',
    'evidence'
  ]);
  if (
    !validId(input.id) ||
    !label(input.label) ||
    !label(input.targetBasis) ||
    !label(input.targetMeasurementBasis) ||
    !label(input.explanation, 1000) ||
    !list(input.adjustmentMetricIds) ||
    !input.adjustmentMetricIds.length ||
    input.adjustmentMetricIds.length > 8 ||
    new Set(input.adjustmentMetricIds).size !== input.adjustmentMetricIds.length ||
    (input.operation !== 'add' && input.operation !== 'subtract' && input.operation !== 'divide')
  )
    fail('FINANCIAL_ADJUSTMENT_INVALID');
  const { sourceMetricId, adjustmentMetricIds } = input;
  if (
    typeof sourceMetricId !== 'string' ||
    !adjustmentMetricIds.every((id): id is string => typeof id === 'string')
  )
    fail('FINANCIAL_ADJUSTMENT_OPERAND');
  const lookup = (id: unknown) => {
    const result = typeof id === 'string' ? metrics.get(id) : undefined;
    if (!result) fail('FINANCIAL_ADJUSTMENT_OPERAND');
    return result;
  };
  const operand = lookup(input.sourceMetricId),
    others = input.adjustmentMetricIds.map(lookup);
  if (input.operation === 'divide' && others.length !== 1) fail('FINANCIAL_ADJUSTMENT_OPERAND');
  if (
    others.some(
      (other) =>
        other.company !== operand.company ||
        other.scope !== operand.scope ||
        !samePeriod(other, operand) ||
        (input.operation === 'divide' ? other.unit !== 'x' : other.unit !== operand.unit)
    )
  )
    fail('FINANCIAL_ADJUSTMENT_INCOMPATIBLE');
  const evidence = contexts(disclosures, input.evidence);
  if (
    evidence.some(
      (e) => sourceAt(disclosures, e.disclosureId).record.disclosure.company !== operand.company
    )
  )
    fail('FINANCIAL_ADJUSTMENT_SOURCE');
  const { value, missing } = applyFinancialAdjustment(input.operation, operand.value, [
    others[0].value,
    ...others.slice(1).map((item) => item.value)
  ]);
  const body = {
    schemaVersion: 'financial-adjusted-metric@1' as const,
    id: input.id,
    label: input.label,
    concept: operand.concept,
    company: operand.company,
    disclosureId: operand.disclosureId,
    disclosureRecordSha256: operand.disclosureRecordSha256,
    originalSha256: operand.originalSha256,
    period: operand.period,
    basis: input.targetBasis,
    scope: operand.scope,
    measurementBasis: input.targetMeasurementBasis,
    raw: null,
    reportedValue: null,
    reportedUnit: null,
    value,
    unit: operand.unit,
    missing,
    selection: null,
    evidence,
    adjustment: {
      operation: input.operation,
      sourceMetricId,
      adjustmentMetricIds: [...adjustmentMetricIds],
      operandReceiptIds: [operand, ...others].map((m) => m.receiptId),
      explanation: input.explanation
    } satisfies Adjustment,
    interpretationStatus: 'explicit-operator-adjustment; no implied accounting equivalence',
    arithmetic: FINANCIAL_ARITHMETIC
  };
  return { ...body, receiptId: 'financial-metric:sha256:' + digest(body) };
}

function compare(metrics: Metrics, input: unknown) {
  exact(input, ['id', 'label', 'baselineMetricId', 'currentMetricId']);
  if (!validId(input.id) || !label(input.label)) fail('FINANCIAL_COMPARISON_ID');
  const { baselineMetricId, currentMetricId } = input;
  if (typeof baselineMetricId !== 'string' || typeof currentMetricId !== 'string')
    fail('FINANCIAL_COMPARISON_OPERAND');
  const before =
      typeof input.baselineMetricId === 'string' ? metrics.get(input.baselineMetricId) : undefined,
    after =
      typeof input.currentMetricId === 'string' ? metrics.get(input.currentMetricId) : undefined;
  if (!before || !after || before.id === after.id) fail('FINANCIAL_COMPARISON_OPERAND');
  const { status, unit, reasons, warnings, difference, growthPercent, calculation } =
    compareFinancialPeriods(before, after);
  const body = {
    schemaVersion: 'financial-period-comparison@1',
    ...input,
    id: input.id,
    label: input.label,
    baselineMetricId,
    currentMetricId,
    status,
    operandReceiptIds: [before.receiptId, after.receiptId],
    unit,
    reasons,
    warnings,
    baselineValue: before.value,
    currentValue: after.value,
    difference,
    growthPercent,
    calculation,
    arithmetic: FINANCIAL_ARITHMETIC
  };
  return { ...body, receiptId: 'financial-comparison:sha256:' + digest(body) };
}

export function validateFinancialPlan(input: unknown): Plan {
  exact(
    input,
    [
      'schemaVersion',
      'id',
      'title',
      'disclosures',
      'metrics',
      'adjustments',
      'comparisons',
      'sections'
    ],
    ['sourcePins']
  );
  const plan = input;
  if (
    plan.schemaVersion !== 'financial-report-plan@1' ||
    !validId(plan.id) ||
    !label(plan.title, 300) ||
    !list(plan.disclosures) ||
    !plan.disclosures.length ||
    plan.disclosures.length > 16 ||
    !plan.disclosures.every(validId) ||
    new Set(plan.disclosures).size !== plan.disclosures.length ||
    !list(plan.metrics) ||
    !plan.metrics.length ||
    plan.metrics.length > 128 ||
    !list(plan.adjustments) ||
    plan.adjustments.length > 32 ||
    !list(plan.comparisons) ||
    plan.comparisons.length > 64 ||
    !list(plan.sections) ||
    !plan.sections.length ||
    plan.sections.length > 32
  )
    fail('FINANCIAL_PLAN_INVALID');
  const ids = new Set<string>();
  const pins = plan.sourcePins;
  if (
    pins !== undefined &&
    (!record(pins) ||
      Object.keys(pins).length !== plan.disclosures.length ||
      plan.disclosures.some((id) => !validHash(pins[id])))
  )
    fail('FINANCIAL_SOURCE_PINS');
  for (const metric of [...plan.metrics, ...plan.adjustments]) {
    if (!record(metric) || !validId(metric.id) || ids.has(metric.id))
      fail('FINANCIAL_DUPLICATE_METRIC');
    ids.add(metric.id);
  }
  const comparisonIds = new Set<string>();
  for (const comparison of plan.comparisons) {
    if (
      !record(comparison) ||
      !validId(comparison.id) ||
      comparisonIds.has(comparison.id) ||
      ids.has(comparison.id)
    )
      fail('FINANCIAL_DUPLICATE_COMPARISON');
    comparisonIds.add(comparison.id);
  }
  const sectionIds = new Set<string>();
  for (const section of plan.sections) {
    exact(section, ['id', 'title', 'metricIds', 'comparisonIds', 'chart']);
    if (
      !validId(section.id) ||
      sectionIds.has(section.id) ||
      !label(section.title) ||
      !list(section.metricIds) ||
      !section.metricIds.length ||
      section.metricIds.length > 24 ||
      new Set(section.metricIds).size !== section.metricIds.length ||
      section.metricIds.some((id) => typeof id !== 'string' || !ids.has(id)) ||
      !list(section.comparisonIds) ||
      section.comparisonIds.some((id) => typeof id !== 'string' || !comparisonIds.has(id)) ||
      typeof section.chart !== 'boolean'
    )
      fail('FINANCIAL_SECTION_INVALID');
    sectionIds.add(section.id);
  }
  // Full nested metrics and comparison selectors are deliberately unknown until
  // their own exact-field validation. Keep bytes/order of this checked plan.
  return structuredClone(plan) as Plan;
}

export function compileFinancialDataset(input: unknown, disclosures: DisclosureMap) {
  const plan = validateFinancialPlan(input);
  if (
    !(disclosures instanceof Map) ||
    disclosures.size !== plan.disclosures.length ||
    plan.disclosures.some((id) => !disclosures.has(id))
  )
    fail('FINANCIAL_DISCLOSURE_NOT_SELECTED');
  const pins = plan.sourcePins;
  if (
    pins &&
    plan.disclosures.some((id) => pins[id] !== sourceAt(disclosures, id).record.originalSha256)
  )
    fail('FINANCIAL_SOURCE_PIN_CHANGED');
  const metrics: Metrics = new Map();
  for (const input of plan.metrics) {
    const metric = extractFinancialMetric(disclosures, input);
    metrics.set(metric.id, metric);
  }
  for (const input of plan.adjustments) {
    const metric = adjustment(disclosures, metrics, input);
    metrics.set(metric.id, metric);
  }
  const comparisons = plan.comparisons.map((input) => compare(metrics, input));
  const body = {
    schemaVersion: 'financial-report-dataset@1',
    id: plan.id,
    title: plan.title,
    planSha256: digest(plan),
    disclosures: plan.disclosures.map((id) => {
      const source = sourceAt(disclosures, id);
      const descriptor: RecordValue = source.record.disclosure;
      return {
        id,
        recordSha256: source.recordSha256,
        ...descriptor,
        originalSha256: source.record.originalSha256,
        evidenceSha256: source.record.evidenceSha256
      };
    }),
    metrics: [...metrics.values()],
    comparisons,
    sections: plan.sections,
    arithmetic: FINANCIAL_ARITHMETIC
  };
  return { ...body, sha256: digest(body) };
}

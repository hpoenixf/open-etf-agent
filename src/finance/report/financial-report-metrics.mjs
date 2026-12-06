import { isDeepStrictEqual } from 'node:util';
import { calculateChange } from '../../calculation.mjs';
import { sha256 } from '../../source.mjs';
import {
  digest,
  fail,
  keys,
  label,
  plain,
  validId,
  validHash,
  period
} from './financial-report-evidence.mjs';

export const FINANCIAL_ARITHMETIC =
  'IEEE-754 binary64; no rounding applied; display rounding never feeds computation';
const scale = new Map([
  ['USD', { currency: 'USD', dimension: 'money', factor: 1 }],
  ['USD thousand', { currency: 'USD', dimension: 'money', factor: 1e3 }],
  ['USD million', { currency: 'USD', dimension: 'money', factor: 1e6 }],
  ['USD billion', { currency: 'USD', dimension: 'money', factor: 1e9 }],
  ['CNY', { currency: 'CNY', dimension: 'money', factor: 1 }],
  ['CNY thousand', { currency: 'CNY', dimension: 'money', factor: 1e3 }],
  ['CNY million', { currency: 'CNY', dimension: 'money', factor: 1e6 }],
  ['CNY 100 million', { currency: 'CNY', dimension: 'money', factor: 1e8 }],
  ['CNY billion', { currency: 'CNY', dimension: 'money', factor: 1e9 }],
  ['HKD', { currency: 'HKD', dimension: 'money', factor: 1 }],
  ['HKD million', { currency: 'HKD', dimension: 'money', factor: 1e6 }],
  ['HKD billion', { currency: 'HKD', dimension: 'money', factor: 1e9 }],
  ['USD/share', { currency: 'USD', dimension: 'per-share', factor: 1 }],
  ['CNY/share', { currency: 'CNY', dimension: 'per-share', factor: 1 }],
  ['HKD/share', { currency: 'HKD', dimension: 'per-share', factor: 1 }],
  ['%', { currency: null, dimension: 'percent', factor: 1 }],
  ['x', { currency: null, dimension: 'ratio', factor: 1 }],
  ['count', { currency: null, dimension: 'count', factor: 1 }],
  ['thousand shares', { currency: null, dimension: 'shares', factor: 1e3 }],
  ['million shares', { currency: null, dimension: 'shares', factor: 1e6 }]
]);
export const financialUnits = Object.freeze([...scale.keys()]);
const missingCodes = new Set([
  'not-disclosed',
  'not-reported-for-period',
  'no-text-layer',
  'ambiguous',
  'unreadable'
]);
const numeric = (raw) =>
  /^(?:\(?[-+]?\d{1,3}(?:,\d{3})+(?:\.\d+)?\)?|\(?[-+]?\d+(?:\.\d+)?\)?)(?:%)?$/.test(raw);

export function parseFinancialNumber(raw) {
  if (typeof raw !== 'string') fail('FINANCIAL_NUMBER_INVALID');
  raw = raw.trim().replace(/^[$¥￥]\s*/, '');
  if (['—', '–', '-', '--', 'N/A', 'n/a', 'NA', 'NM', 'N.M.', ''].includes(raw)) return null;
  if (!numeric(raw) || raw.startsWith('(') !== raw.replace(/%$/, '').endsWith(')'))
    fail('FINANCIAL_NUMBER_INVALID');
  const n = Number(
    raw
      .replaceAll(',', '')
      .replace(/%$/, '')
      .replace(/^\((.*)\)$/, '-$1')
  );
  if (!Number.isFinite(n) || Math.abs(n) > 1e15) fail('FINANCIAL_NUMBER_LIMIT');
  return Object.is(n, -0) ? 0 : n;
}
function tokens(line) {
  // A token is a complete numeric item, not a partial substring of 2024-09-28,
  // 1,23 or an identifier. Page/line context remains visible for human review.
  return line
    .trim()
    .split(/\s+/)
    .map((text) => text.replace(/^[$¥￥]/, '').replace(/^[：:]/, ''))
    .filter(
      (text) =>
        numeric(text) || ['—', '–', '-', '--', 'N/A', 'n/a', 'NA', 'NM', 'N.M.'].includes(text)
    );
}
function sourceAt(disclosures, id) {
  if (!validId(id) || !disclosures.has(id)) fail('FINANCIAL_DISCLOSURE_NOT_SELECTED');
  return disclosures.get(id);
}
function pageAt(source, number) {
  if (!Number.isSafeInteger(number) || number < 1 || number > source.evidence.pages.length)
    fail('FINANCIAL_PAGE_NOT_FOUND');
  return source.evidence.pages[number - 1];
}

export function evidenceContext(disclosures, input) {
  keys(input, ['disclosureId', 'page', 'fromLine', 'toLine']);
  const source = sourceAt(disclosures, input.disclosureId),
    page = pageAt(source, input.page),
    lines = page.text.split('\n');
  if (
    !Number.isSafeInteger(input.fromLine) ||
    !Number.isSafeInteger(input.toLine) ||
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
    disclosureId: input.disclosureId,
    originalSha256: source.record.originalSha256,
    page: input.page,
    fromLine: input.fromLine,
    toLine: input.toLine,
    sourceRef: page.sourceRef,
    pageSha256: page.sha256,
    text,
    sha256: sha256(text)
  };
}
function contexts(disclosures, input) {
  if (!Array.isArray(input) || !input.length || input.length > 12)
    fail('FINANCIAL_CONTEXT_REQUIRED');
  return input.map((value) => evidenceContext(disclosures, value));
}

export function extractFinancialMetric(disclosures, input) {
  keys(input, ['id', 'label', 'concept', 'disclosureId', 'selector', 'interpretation']);
  if (!validId(input.id) || !validId(input.concept) || !label(input.label))
    fail('FINANCIAL_METRIC_ID');
  const source = sourceAt(disclosures, input.disclosureId),
    descriptor = source.record.disclosure;
  const interpretation = input.interpretation;
  keys(interpretation, [
    'unit',
    'normalizedUnit',
    'basis',
    'scope',
    'measurementBasis',
    'period',
    'evidence'
  ]);
  const unit = scale.get(interpretation.unit),
    normalized = scale.get(interpretation.normalizedUnit);
  if (
    !unit ||
    !normalized ||
    unit.currency !== normalized.currency ||
    unit.dimension !== normalized.dimension ||
    ![interpretation.basis, interpretation.scope, interpretation.measurementBasis].every((value) =>
      label(value)
    )
  )
    fail('FINANCIAL_UNIT_OR_BASIS');
  const reportingPeriod = period(interpretation.period);
  if (reportingPeriod.end > descriptor.period.end) fail('FINANCIAL_PERIOD_NOT_IN_DISCLOSURE');
  const support =
    input.selector?.kind === 'missing' &&
    Array.isArray(interpretation.evidence) &&
    interpretation.evidence.length === 0
      ? []
      : contexts(disclosures, interpretation.evidence);
  if (support.some((e) => e.disclosureId !== input.disclosureId))
    fail('FINANCIAL_INTERPRETATION_SOURCE');
  const selector = input.selector;
  let raw = null,
    value = null,
    selection = null,
    missing = null;
  if (selector?.kind === 'missing') {
    keys(selector, ['kind', 'reason', 'pages']);
    if (
      !missingCodes.has(selector.reason) ||
      !Array.isArray(selector.pages) ||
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
      pages: selector.pages.map((number) => ({
        page: number,
        sha256: pageAt(source, number).sha256,
        readOutcome: pageAt(source, number).readOutcome
      }))
    };
  } else if (selector?.kind === 'line-token') {
    keys(selector, ['kind', 'page', 'line', 'token']);
    const page = pageAt(source, selector.page),
      lines = page.text.split('\n');
    if (
      !Number.isSafeInteger(selector.line) ||
      selector.line < 1 ||
      selector.line > lines.length ||
      !Number.isSafeInteger(selector.token) ||
      selector.token < 1 ||
      selector.token > 32
    )
      fail('FINANCIAL_SELECTOR_RANGE');
    if (!page.text.trim()) {
      missing = 'no-text-layer';
    } else {
      const found = tokens(lines[selector.line - 1]);
      if (selector.token > found.length) fail('FINANCIAL_TOKEN_NOT_FOUND');
      raw = found[selector.token - 1];
      value = parseFinancialNumber(raw);
      missing = value === null ? 'not-disclosed' : null;
    }
    selection = {
      ...selector,
      raw,
      lineText: lines[selector.line - 1],
      pageSha256: page.sha256,
      sourceRef: page.sourceRef
    };
    if (
      !support.some(
        (e) => e.page === selector.page && e.fromLine <= selector.line && e.toLine >= selector.line
      )
    )
      fail('FINANCIAL_VALUE_CONTEXT_REQUIRED');
  } else if (selector?.kind === 'glyph-span') {
    keys(selector, ['kind', 'page', 'fromLine', 'toLine']);
    const page = pageAt(source, selector.page),
      lines = page.text.split('\n');
    if (
      !Number.isSafeInteger(selector.fromLine) ||
      !Number.isSafeInteger(selector.toLine) ||
      selector.fromLine < 1 ||
      selector.toLine < selector.fromLine ||
      selector.toLine > lines.length ||
      selector.toLine - selector.fromLine > 24
    )
      fail('FINANCIAL_SELECTOR_RANGE');
    const items = lines.slice(selector.fromLine - 1, selector.toLine);
    // Some native PDFs emit one glyph per parser item. This is an explicit
    // selection of the whole numeric span, never a changed PDF reading order.
    if (items.some((text) => text.length !== 1 || !/[0-9.,()$¥￥%+\-]/u.test(text)))
      fail('FINANCIAL_GLYPH_SELECTION');
    const boundary = (text) =>
      typeof text === 'string' && text.length === 1 && /[0-9.,()%+\-]/u.test(text);
    if (boundary(lines[selector.fromLine - 2]) || boundary(lines[selector.toLine]))
      fail('FINANCIAL_GLYPH_BOUNDARY');
    raw = items.join('');
    value = parseFinancialNumber(raw);
    missing = value === null ? 'not-disclosed' : null;
    selection = {
      ...selector,
      raw,
      projection: 'concatenate-selected-glyph-items@1',
      originalItems: items,
      pageSha256: page.sha256,
      sourceRef: page.sourceRef
    };
    if (
      !support.some(
        (e) =>
          e.page === selector.page && e.fromLine <= selector.fromLine && e.toLine >= selector.toLine
      )
    )
      fail('FINANCIAL_VALUE_CONTEXT_REQUIRED');
  } else if (selector?.kind === 'table-cell') {
    keys(selector, ['kind', 'page', 'table', 'row', 'column']);
    const page = pageAt(source, selector.page);
    if (
      [selector.table, selector.row, selector.column].some((n) => !Number.isSafeInteger(n) || n < 1)
    )
      fail('FINANCIAL_SELECTOR_RANGE');
    const table = source.evidence.tables[selector.page - 1]?.[selector.table - 1];
    const row = table?.rows?.[selector.row - 1],
      cell = row?.cells?.[selector.column - 1];
    if (!cell) fail('FINANCIAL_CELL_NOT_FOUND');
    raw = cell.text;
    value = parseFinancialNumber(raw);
    missing = value === null ? 'not-disclosed' : null;
    selection = {
      ...selector,
      raw,
      caption: table.caption,
      rowLabel: row.label,
      header: table.headers[selector.column - 1],
      tableUnit: table.unit,
      at: cell.at,
      pageSha256: page.sha256,
      sourceRef: page.sourceRef
    };
  } else fail('FINANCIAL_SELECTOR_KIND');
  const factor = unit.factor / normalized.factor;
  const normalizedValue = value === null ? null : value * factor;
  if (
    normalizedValue !== null &&
    (!Number.isFinite(normalizedValue) || Math.abs(normalizedValue) > 1e15)
  )
    fail('FINANCIAL_NUMBER_LIMIT');
  const body = {
    schemaVersion: 'financial-metric@1',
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

function samePeriod(left, right) {
  return isDeepStrictEqual(left.period, right.period);
}
function adjustment(disclosures, metrics, input) {
  keys(input, [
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
    !Array.isArray(input.adjustmentMetricIds) ||
    !input.adjustmentMetricIds.length ||
    input.adjustmentMetricIds.length > 8 ||
    new Set(input.adjustmentMetricIds).size !== input.adjustmentMetricIds.length ||
    !['add', 'subtract', 'divide'].includes(input.operation)
  )
    fail('FINANCIAL_ADJUSTMENT_INVALID');
  const operand = metrics.get(input.sourceMetricId),
    others = input.adjustmentMetricIds.map((id) => metrics.get(id));
  if (
    !operand ||
    others.some((value) => !value) ||
    (input.operation === 'divide' && others.length !== 1)
  )
    fail('FINANCIAL_ADJUSTMENT_OPERAND');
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
  let value = null,
    missing = null;
  if ([operand, ...others].some((m) => m.value === null)) missing = 'adjustment-input-missing';
  else if (input.operation === 'divide' && others[0].value <= 0)
    missing = 'invalid-adjustment-divisor';
  else {
    const total = others.reduce((sum, item) => sum + item.value, 0);
    value =
      input.operation === 'divide'
        ? operand.value / others[0].value
        : input.operation === 'add'
          ? operand.value + total
          : operand.value - total;
    if (!Number.isFinite(value) || Math.abs(value) > 1e15) fail('FINANCIAL_NUMBER_LIMIT');
  }
  const body = {
    schemaVersion: 'financial-adjusted-metric@1',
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
      sourceMetricId: input.sourceMetricId,
      adjustmentMetricIds: [...input.adjustmentMetricIds],
      operandReceiptIds: [operand, ...others].map((m) => m.receiptId),
      explanation: input.explanation
    },
    interpretationStatus: 'explicit-operator-adjustment; no implied accounting equivalence',
    arithmetic: FINANCIAL_ARITHMETIC
  };
  return { ...body, receiptId: 'financial-metric:sha256:' + digest(body) };
}

function compare(metrics, input) {
  keys(input, ['id', 'label', 'baselineMetricId', 'currentMetricId']);
  if (!validId(input.id) || !label(input.label)) fail('FINANCIAL_COMPARISON_ID');
  const before = metrics.get(input.baselineMetricId),
    after = metrics.get(input.currentMetricId);
  if (!before || !after || before.id === after.id) fail('FINANCIAL_COMPARISON_OPERAND');
  const reasons = [];
  for (const key of ['company', 'concept', 'unit', 'basis', 'scope', 'measurementBasis'])
    if (before[key] !== after[key]) reasons.push(key + '-mismatch');
  if (before.period.kind !== after.period.kind) reasons.push('period-kind-mismatch');
  if (before.period.end >= after.period.end) reasons.push('period-order-invalid');
  const days = (p) => (Date.parse(p.end) - Date.parse(p.start)) / 86400000 + 1;
  if (Math.abs(days(before.period) - days(after.period)) > 7)
    reasons.push('period-duration-mismatch');
  if (before.value === null || after.value === null) reasons.push('missing-input');
  const comparable = reasons.length === 0;
  let calculation = null,
    difference = null,
    growthPercent = null;
  const warnings = [];
  if (comparable) {
    difference = after.value - before.value;
    if (before.value === 0) warnings.push('zero-baseline-growth-unavailable');
    else if (before.value < 0) warnings.push('negative-baseline-growth-not-meaningful');
    else {
      calculation = calculateChange({
        baseline: before.value,
        current: after.value,
        baselineUnit: before.unit,
        currentUnit: after.unit
      });
      difference = calculation.difference;
      growthPercent = calculation.increaseRatio * 100;
    }
    if (days(before.period) !== days(after.period))
      warnings.push('reported-period-durations-differ');
  }
  const body = {
    schemaVersion: 'financial-period-comparison@1',
    ...input,
    status: comparable ? 'comparable' : 'not-comparable',
    operandReceiptIds: [before.receiptId, after.receiptId],
    unit: comparable ? before.unit : null,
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

export function validateFinancialPlan(plan) {
  keys(
    plan,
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
  if (
    plan.schemaVersion !== 'financial-report-plan@1' ||
    !validId(plan.id) ||
    !label(plan.title, 300) ||
    !Array.isArray(plan.disclosures) ||
    !plan.disclosures.length ||
    plan.disclosures.length > 16 ||
    !plan.disclosures.every(validId) ||
    new Set(plan.disclosures).size !== plan.disclosures.length ||
    !Array.isArray(plan.metrics) ||
    !plan.metrics.length ||
    plan.metrics.length > 128 ||
    !Array.isArray(plan.adjustments) ||
    plan.adjustments.length > 32 ||
    !Array.isArray(plan.comparisons) ||
    plan.comparisons.length > 64 ||
    !Array.isArray(plan.sections) ||
    !plan.sections.length ||
    plan.sections.length > 32
  )
    fail('FINANCIAL_PLAN_INVALID');
  const ids = new Set();
  if (
    plan.sourcePins !== undefined &&
    (!plain(plan.sourcePins) ||
      Object.keys(plan.sourcePins).length !== plan.disclosures.length ||
      plan.disclosures.some((id) => !validHash(plan.sourcePins[id])))
  )
    fail('FINANCIAL_SOURCE_PINS');
  for (const metric of [...plan.metrics, ...plan.adjustments]) {
    if (!validId(metric?.id) || ids.has(metric.id)) fail('FINANCIAL_DUPLICATE_METRIC');
    ids.add(metric.id);
  }
  const comparisonIds = new Set();
  for (const comparison of plan.comparisons) {
    if (!validId(comparison?.id) || comparisonIds.has(comparison.id) || ids.has(comparison.id))
      fail('FINANCIAL_DUPLICATE_COMPARISON');
    comparisonIds.add(comparison.id);
  }
  const sectionIds = new Set();
  for (const section of plan.sections) {
    keys(section, ['id', 'title', 'metricIds', 'comparisonIds', 'chart']);
    if (
      !validId(section.id) ||
      sectionIds.has(section.id) ||
      !label(section.title) ||
      !Array.isArray(section.metricIds) ||
      !section.metricIds.length ||
      section.metricIds.length > 24 ||
      new Set(section.metricIds).size !== section.metricIds.length ||
      section.metricIds.some((id) => !ids.has(id)) ||
      !Array.isArray(section.comparisonIds) ||
      section.comparisonIds.some((id) => !comparisonIds.has(id)) ||
      typeof section.chart !== 'boolean'
    )
      fail('FINANCIAL_SECTION_INVALID');
    sectionIds.add(section.id);
  }
  return structuredClone(plan);
}

export function compileFinancialDataset(plan, disclosures) {
  plan = validateFinancialPlan(plan);
  if (
    !(disclosures instanceof Map) ||
    disclosures.size !== plan.disclosures.length ||
    plan.disclosures.some((id) => !disclosures.has(id))
  )
    fail('FINANCIAL_DISCLOSURE_NOT_SELECTED');
  if (
    plan.sourcePins &&
    plan.disclosures.some((id) => plan.sourcePins[id] !== disclosures.get(id).record.originalSha256)
  )
    fail('FINANCIAL_SOURCE_PIN_CHANGED');
  const metrics = new Map();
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
      const source = disclosures.get(id);
      return {
        id,
        recordSha256: source.recordSha256,
        ...source.record.disclosure,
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

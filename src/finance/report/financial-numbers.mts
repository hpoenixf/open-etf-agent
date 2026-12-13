import { calculateChange, type CalculationFact } from '../../core/calculation.mts';

// Only units with a known dimension and matching currency may be normalized.
type UnitScale =
  | { currency: 'USD' | 'CNY' | 'HKD'; dimension: 'money' | 'per-share'; factor: number }
  | { currency: null; dimension: 'percent' | 'ratio' | 'count' | 'shares'; factor: number };

export const FINANCIAL_ARITHMETIC =
  'IEEE-754 binary64; no rounding applied; display rounding never feeds computation';
const scale = new Map<string, UnitScale>([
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
type FinancialNumberError = 'FINANCIAL_NUMBER_INVALID' | 'FINANCIAL_NUMBER_LIMIT';
function failNumber(code: FinancialNumberError): never {
  // Keep the same code on Error consumed by the existing CLI and receipt verifier.
  throw Object.assign(new Error(code), { code });
}

const numeric = (raw: string) =>
  /^(?:\(?[-+]?\d{1,3}(?:,\d{3})+(?:\.\d+)?\)?|\(?[-+]?\d+(?:\.\d+)?\)?)(?:%)?$/.test(raw);

export function parseFinancialNumber(input: unknown): number | null {
  if (typeof input !== 'string') return failNumber('FINANCIAL_NUMBER_INVALID');
  const raw = input.trim().replace(/^[$¥￥]\s*/, '');
  if (['—', '–', '-', '--', 'N/A', 'n/a', 'NA', 'NM', 'N.M.', ''].includes(raw)) return null;
  if (!numeric(raw) || raw.startsWith('(') !== raw.replace(/%$/, '').endsWith(')'))
    failNumber('FINANCIAL_NUMBER_INVALID');
  const n = Number(
    raw
      .replaceAll(',', '')
      .replace(/%$/, '')
      .replace(/^\((.*)\)$/, '-$1')
  );
  assertFinancialRange(n);
  return Object.is(n, -0) ? 0 : n;
}
export function financialNumberTokens(line: string): string[] {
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

function assertFinancialRange(value: number): void {
  if (!Number.isFinite(value) || Math.abs(value) > 1e15) failNumber('FINANCIAL_NUMBER_LIMIT');
}

export function financialScale(reported: unknown, target: unknown): number | null {
  if (typeof reported !== 'string' || typeof target !== 'string') return null;
  const from = scale.get(reported);
  const to = scale.get(target);
  if (!from || !to || from.currency !== to.currency || from.dimension !== to.dimension) return null;
  return from.factor / to.factor;
}

export function normalizeFinancialNumber(reported: number | null, factor: number): number | null {
  if (reported === null) return null;
  const result = reported * factor;
  assertFinancialRange(result);
  return result;
}

type Operation = 'add' | 'subtract' | 'divide';
type AdjustmentAmount =
  | { value: number; missing: null }
  | { value: null; missing: 'adjustment-input-missing' | 'invalid-adjustment-divisor' };

type AdjustmentOperands = readonly [number | null, ...(number | null)[]];

function knownOperands(operands: AdjustmentOperands): operands is readonly [number, ...number[]] {
  return operands.every((item) => item !== null);
}

/** The metrics layer has already enforced operand count, units and matching evidence. */
export function applyFinancialAdjustment(
  operation: Operation,
  operand: number | null,
  others: AdjustmentOperands
): AdjustmentAmount {
  // Narrow the entire series before any arithmetic, instead of letting null become zero.
  if (operand === null || !knownOperands(others))
    return { value: null, missing: 'adjustment-input-missing' };
  if (operation === 'divide' && others[0] <= 0)
    return { value: null, missing: 'invalid-adjustment-divisor' };
  const total = others.reduce((sum, item) => sum + item, 0);
  const value =
    operation === 'divide'
      ? operand / others[0]
      : operation === 'add'
        ? operand + total
        : operand - total;
  assertFinancialRange(value);
  return { value, missing: null };
}

type ReportingPeriod = { start: string; end: string; kind: string };
type PeriodAmount = {
  company: string;
  concept: string;
  unit: string;
  basis: string;
  scope: string;
  measurementBasis: string;
  period: ReportingPeriod;
  value: number | null;
};
type ComparableField = Exclude<keyof PeriodAmount, 'period' | 'value'>;
type Reason =
  | `${ComparableField}-mismatch`
  | 'period-kind-mismatch'
  | 'period-order-invalid'
  | 'period-duration-mismatch'
  | 'missing-input';
type Warning =
  | 'zero-baseline-growth-unavailable'
  | 'negative-baseline-growth-not-meaningful'
  | 'reported-period-durations-differ';
interface ComparisonBasis {
  reasons: Reason[];
  warnings: Warning[];
}
type PeriodComparison =
  | (ComparisonBasis & {
      status: 'comparable';
      unit: string;
      difference: number;
      growthPercent: number | null;
      calculation: CalculationFact | null;
    })
  | (ComparisonBasis & {
      status: 'not-comparable';
      unit: null;
      difference: null;
      growthPercent: null;
      calculation: null;
    });

export function compareFinancialPeriods(
  before: PeriodAmount,
  after: PeriodAmount
): PeriodComparison {
  const reasons: Reason[] = [];
  const fields: ComparableField[] = [
    'company',
    'concept',
    'unit',
    'basis',
    'scope',
    'measurementBasis'
  ];
  for (const key of fields) if (before[key] !== after[key]) reasons.push(`${key}-mismatch`);
  if (before.period.kind !== after.period.kind) reasons.push('period-kind-mismatch');
  if (before.period.end >= after.period.end) reasons.push('period-order-invalid');
  const days = (period: ReportingPeriod) =>
    (Date.parse(period.end) - Date.parse(period.start)) / 86400000 + 1;
  if (Math.abs(days(before.period) - days(after.period)) > 7)
    reasons.push('period-duration-mismatch');
  if (before.value === null || after.value === null) reasons.push('missing-input');
  const warnings: Warning[] = [];
  if (reasons.length || before.value === null || after.value === null)
    return {
      status: 'not-comparable',
      unit: null,
      reasons,
      warnings,
      difference: null,
      growthPercent: null,
      calculation: null
    };
  let difference = after.value - before.value;
  let growthPercent: number | null = null;
  let calculation: CalculationFact | null = null;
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
  if (days(before.period) !== days(after.period)) warnings.push('reported-period-durations-differ');
  return {
    status: 'comparable',
    unit: before.unit,
    reasons,
    warnings,
    difference,
    growthPercent,
    calculation
  };
}

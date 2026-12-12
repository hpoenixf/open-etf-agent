import {
  applyFinancialAdjustment,
  compareFinancialPeriods,
  financialScale,
  parseFinancialNumber
} from '../../src/finance/report/financial-numbers.mts';

const parsed = parseFinancialNumber('---');
// @ts-expect-error An undisclosed amount is not a number.
const knownReportedValue: number = parsed;
void knownReportedValue;
const scale = financialScale('CNY million', 'CNY');
// @ts-expect-error A rejected conversion is not a valid factor.
const factor: number = scale;
void factor;
// @ts-expect-error The metric only exposes supported operator choices.
applyFinancialAdjustment('multiply', 1, [2]);
// @ts-expect-error The arithmetic contract requires an explicit operand.
applyFinancialAdjustment('divide', 1, []);

const adjusted = applyFinancialAdjustment('divide', parsed, [2]);
if (adjusted.missing !== null) {
  const missing: null = adjusted.value;
  void missing;
  // @ts-expect-error Missing numbers must carry their missing status through arithmetic.
  const known: number = adjusted.value;
  void known;
}

const comparable = {
  company: 'Synthetic',
  concept: 'Revenue',
  unit: 'CNY',
  basis: 'reported',
  scope: 'group',
  measurementBasis: 'recognized',
  period: { start: '2025-01-01', end: '2025-12-31', kind: 'fiscal-year' },
  value: parsed
};
const compared = compareFinancialPeriods(comparable, comparable);
if (compared.status === 'not-comparable') {
  // @ts-expect-error Incompatible comparisons do not provide a numerical difference.
  const amount: number = compared.difference;
  void amount;
}

const CALCULATION = 'calculate_change@1';
const ARITHMETIC = 'IEEE-754 binary64; no rounding applied';

export interface CalculationInputs {
  readonly baseline: number;
  readonly current: number;
  readonly baselineUnit: string;
  readonly currentUnit: string;
}

interface ComparisonOperand {
  readonly rowIndex: number;
  readonly rowId: string;
  readonly field: 'value';
}

interface ComparisonBinding {
  readonly schemaVersion: 'comparison-binding@1';
  // Shape validation does not qualify provenance; ResultStore reopens the source
  // and checks the selected rows against the original bytes.
  readonly sourceRef: unknown;
  readonly contentHash: unknown;
  readonly selection: Record<'offset' | 'limit', unknown>;
  readonly coverage: Record<
    'offset' | 'requested' | 'total' | 'returned' | 'complete' | 'storedTableComplete',
    unknown
  > & { readonly rowIndices: readonly unknown[] };
  readonly baseline: ComparisonOperand;
  readonly current: ComparisonOperand;
  readonly unit: string;
  readonly currency: string;
  readonly dataAsOf: string;
}

export interface CalculationFact {
  readonly inputs: CalculationInputs;
  readonly difference: number;
  readonly unit: string;
  readonly ratio: number;
  readonly increaseRatio: number;
  readonly calculation: typeof CALCULATION;
  readonly arithmetic: typeof ARITHMETIC;
  readonly binding?: ComparisonBinding;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function exact<K extends string>(value: unknown, keys: readonly K[]): value is Record<K, unknown> {
  return isRecord(value) && Object.keys(value).sort().join(',') === keys.slice().sort().join(',');
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function boundedLabel(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 40;
}

function isComparisonOperand(operand: unknown): operand is ComparisonOperand {
  return (
    exact(operand, ['rowIndex', 'rowId', 'field']) &&
    typeof operand.rowIndex === 'number' &&
    Number.isSafeInteger(operand.rowIndex) &&
    operand.rowIndex >= 0 &&
    operand.rowIndex <= 31 &&
    typeof operand.rowId === 'string' &&
    /^[A-Za-z0-9_-]{1,64}$/.test(operand.rowId) &&
    operand.field === 'value'
  );
}

function validateComparisonBinding(binding: unknown): asserts binding is ComparisonBinding {
  if (
    !exact(binding, [
      'schemaVersion',
      'sourceRef',
      'contentHash',
      'selection',
      'coverage',
      'baseline',
      'current',
      'unit',
      'currency',
      'dataAsOf'
    ]) ||
    binding.schemaVersion !== 'comparison-binding@1' ||
    !/^result:sha256:[a-f0-9]{64}$/.test(binding.sourceRef as string) ||
    !/^[a-f0-9]{64}$/.test(binding.contentHash as string) ||
    !exact(binding.selection, ['offset', 'limit']) ||
    !exact(binding.coverage, [
      'offset',
      'requested',
      'total',
      'returned',
      'rowIndices',
      'complete',
      'storedTableComplete'
    ]) ||
    !Array.isArray(binding.coverage.rowIndices) ||
    binding.coverage.rowIndices.length > 32 ||
    ![binding.unit, binding.currency, binding.dataAsOf].every(boundedLabel)
  ) {
    throw new Error('Invalid comparison binding');
  }
  if (!isComparisonOperand(binding.baseline) || !isComparisonOperand(binding.current)) {
    throw new Error('Invalid comparison operand binding');
  }
}

function calculateValues(baseline: number, current: number) {
  return {
    difference: current - baseline,
    ratio: current / baseline,
    increaseRatio: (current - baseline) / baseline
  };
}

export function validateCalculation(value: unknown): CalculationFact {
  if (
    !isRecord(value) ||
    !exact(value, [
      'inputs',
      'difference',
      'unit',
      'ratio',
      'increaseRatio',
      'calculation',
      'arithmetic',
      ...(Object.hasOwn(value, 'binding') ? ['binding'] : [])
    ]) ||
    !exact(value.inputs, ['baseline', 'current', 'baselineUnit', 'currentUnit'])
  ) {
    throw new Error('Invalid derived calculation record');
  }
  const { baseline, current, baselineUnit, currentUnit } = value.inputs;
  if (
    !finite(baseline) ||
    !finite(current) ||
    baseline === 0 ||
    typeof baselineUnit !== 'string' ||
    !/^[A-Za-z][A-Za-z0-9 /%_-]{0,39}$/.test(baselineUnit) ||
    baselineUnit !== currentUnit ||
    value.unit !== baselineUnit ||
    value.calculation !== CALCULATION ||
    value.arithmetic !== ARITHMETIC
  ) {
    throw new Error('Invalid calculation identity or units');
  }
  const { difference, ratio, increaseRatio } = calculateValues(baseline, current);
  if (
    ![difference, ratio, increaseRatio].every(Number.isFinite) ||
    value.difference !== difference ||
    value.ratio !== ratio ||
    value.increaseRatio !== increaseRatio
  ) {
    throw new Error('Invalid calculation values');
  }
  const binding = value.binding;
  if (binding !== undefined) validateComparisonBinding(binding);
  return {
    inputs: { baseline, current, baselineUnit, currentUnit },
    difference,
    unit: baselineUnit,
    ratio,
    increaseRatio,
    calculation: value.calculation,
    arithmetic: value.arithmetic,
    ...(binding === undefined ? {} : { binding: structuredClone(binding) })
  };
}

export function calculateChange(inputs: CalculationInputs, binding?: unknown): CalculationFact {
  const { baseline, current, baselineUnit } = inputs;
  const calculationInputs = structuredClone(inputs);
  const { difference, ratio, increaseRatio } = calculateValues(baseline, current);
  return validateCalculation({
    inputs: calculationInputs,
    difference,
    unit: baselineUnit,
    ratio,
    increaseRatio,
    calculation: CALCULATION,
    arithmetic: ARITHMETIC,
    ...(binding === undefined ? {} : { binding })
  });
}

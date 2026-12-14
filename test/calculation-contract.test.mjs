import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateChange, validateCalculation } from '../src/core/calculation.mts';

const inputs = { baseline: 80, current: 100, baselineUnit: 'USD', currentUnit: 'USD' };
const binding = {
  schemaVersion: 'comparison-binding@1',
  sourceRef: 'result:sha256:' + 'a'.repeat(64),
  contentHash: 'b'.repeat(64),
  selection: { offset: 0, limit: 2 },
  coverage: {
    offset: 0,
    requested: 2,
    total: 2,
    returned: 2,
    rowIndices: [0, 1],
    complete: true,
    storedTableComplete: true
  },
  baseline: { rowIndex: 0, rowId: 'previous', field: 'value' },
  current: { rowIndex: 1, rowId: 'later', field: 'value' },
  unit: 'USD',
  currency: 'USD',
  dataAsOf: '2000-12-31'
};

test('typed calculation retains the original record bytes and no binding for standalone numbers', () => {
  const wire =
    '{"inputs":{"baseline":80,"current":100,"baselineUnit":"USD","currentUnit":"USD"},' +
    '"difference":20,"unit":"USD","ratio":1.25,"increaseRatio":0.25,' +
    '"calculation":"calculate_change@1","arithmetic":"IEEE-754 binary64; no rounding applied"}';
  assert.equal(JSON.stringify(calculateChange(inputs)), wire);
  assert.equal(JSON.stringify(validateCalculation(JSON.parse(wire))), wire);
  assert.equal(Object.hasOwn(calculateChange(inputs), 'binding'), false);
});

test('calculation and cold parsing preserve and detach verified comparison payloads', () => {
  const stored = calculateChange(inputs, binding);
  const cold = validateCalculation(JSON.parse(JSON.stringify(stored)));
  assert.deepEqual(cold, stored);
  assert.deepEqual(cold.binding, binding);
  assert.notEqual(stored.binding, binding);
  assert.notEqual(stored.binding.coverage, binding.coverage);
});

test('typed arithmetic keeps binary64 and negative input semantics', () => {
  const fractional = calculateChange({ ...inputs, baseline: 0.3, current: 0.1 });
  assert.equal(fractional.difference, -0.19999999999999998);
  assert.equal(fractional.ratio, 0.33333333333333337);
  const negative = calculateChange({ ...inputs, baseline: -20, current: -10 });
  assert.equal(negative.difference, 10);
  assert.equal(negative.ratio, 0.5);
  assert.equal(negative.increaseRatio, -0.5);
});

test('old calculation rejects invalid inputs, inconsistent arithmetic and malformed shape', () => {
  for (const bad of [
    { ...inputs, current: '100' },
    { ...inputs, currentUnit: 'CNY' },
    { ...inputs, baseline: 0 },
    { ...inputs, current: Infinity }
  ]) {
    assert.throws(() => calculateChange(bad), { message: 'Invalid calculation identity or units' });
  }
  assert.throws(() => validateCalculation({ ...calculateChange(inputs), ratio: 1.2 }), {
    message: 'Invalid calculation values'
  });
  assert.throws(() => validateCalculation({ ...calculateChange(inputs), extra: true }), {
    message: 'Invalid derived calculation record'
  });
  assert.throws(
    () =>
      calculateChange(inputs, { ...binding, coverage: { ...binding.coverage, rowIndices: null } }),
    { message: 'Invalid comparison binding' }
  );
  assert.throws(
    () => calculateChange(inputs, { ...binding, baseline: { ...binding.baseline, rowIndex: 32 } }),
    { message: 'Invalid comparison operand binding' }
  );
});

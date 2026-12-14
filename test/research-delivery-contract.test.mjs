import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  RESEARCH_DELIVERY_LIMITS,
  validateDeliveryArguments
} from '../src/research-project/delivery-parts.mts';

test('delivery arguments preserve exact text and ordered references within byte limits', () => {
  const input = {
    partId: 'part:1',
    text: '😀'.repeat(RESEARCH_DELIVERY_LIMITS.textBytes / 4),
    sourceRefs: ['z', 'a', '界'.repeat(100)],
    chartCallIds: ['chart:2', 'chart:1']
  };
  const output = validateDeliveryArguments(input);
  assert.deepEqual(output, input);
  assert.notEqual(output.sourceRefs, input.sourceRefs);
  assert.notEqual(output.chartCallIds, input.chartCallIds);
  for (const change of [
    { text: input.text + 'a' },
    { text: '\ud800' },
    { text: 'a\0b' },
    { partId: 'https://example.com' },
    { sourceRefs: [...input.sourceRefs, 'z'] },
    { sourceRefs: ['界'.repeat(101)] },
    { chartCallIds: Array.from({ length: 5 }, (_, i) => 'chart:' + i) },
    { extra: true }
  ])
    assert.throws(() => validateDeliveryArguments({ ...input, ...change }), {
      code: 'INVALID_DELIVERY_PART'
    });
});

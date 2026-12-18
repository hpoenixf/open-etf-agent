import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { projectRequestUsage } from '../src/gui-host/owner-request-usage.mts';

const fixture = JSON.parse(
  readFileSync(
    new URL('../fixtures/usage/cli-usage-receipt-example.v1.json', import.meta.url),
    'utf8'
  )
);

// Adapt one normalized CLI diagnostic to an in-memory completed ticket. Cache
// counts and rates belong only to this example, never to the saved receipt.
function example(report, cached, rates) {
  const [{ protocol, ordinal, normalized }] = report.usageDiagnostics;
  const { rows } = projectRequestUsage([
    {
      ticketId: 'example-ticket',
      reservationId: 'example-reservation',
      modelOrdinal: ordinal,
      state: 'completed',
      usageReceipt: { kind: 'reported', protocol, modelKey: 'example-model', ...normalized }
    }
  ]);
  const reported = rows[0].tokens;
  const { input, output } = reported;
  if (!Number.isSafeInteger(cached) || cached < 0 || (input !== null && cached > input)) {
    throw new RangeError('invalid cached input count');
  }
  const values = [input, output, rates?.regularInput, rates?.cachedInput, rates?.output];
  if (!values.every((n) => Number.isSafeInteger(n) && n >= 0)) {
    return { reported, price: { status: 'unknown', amount: null } };
  }
  const amount =
    (input - cached) * rates.regularInput + cached * rates.cachedInput + output * rates.output;
  return { reported, price: { status: 'estimated', amount } };
}

test('CLI usage stays reported while synthetic cache and rate data only affect the estimate', () => {
  const { cachedInputTokens, microUsdPerToken: rates } = fixture.syntheticExampleOnly;
  const { reported, estimatedPrice, missingPrice } = fixture.expected;
  assert.equal(cachedInputTokens, 25);
  assert.deepEqual(rates, { regularInput: 2, cachedInput: 1, output: 4 });
  assert.deepEqual(fixture.usageDiagnostics[0].normalized, reported);
  const report = {
    usageDiagnostics: fixture.usageDiagnostics,
    question: 'EXCLUDED_QUESTION',
    output: { answer: { text: 'EXCLUDED_ANSWER' } },
    headers: { authorization: 'EXCLUDED_CREDENTIAL' },
    body: 'EXCLUDED_PAYLOAD'
  };
  const receipt = example(report, cachedInputTokens, rates);
  assert.deepEqual(receipt, { reported, price: estimatedPrice });
  assert.deepEqual(receipt.reported, { input: 100, output: 20, total: 120 });
  assert.deepEqual(receipt.price, { status: 'estimated', amount: 255 });
  assert.doesNotMatch(JSON.stringify(receipt), /EXCLUDED_|example-model|ticketId|reservationId/);

  assert.deepEqual(missingPrice, { status: 'unknown', amount: null });
  assert.deepEqual(example(report, cachedInputTokens, null), { reported, price: missingPrice });
  for (const key of ['regularInput', 'cachedInput', 'output']) {
    const partial = { ...rates };
    delete partial[key];
    assert.deepEqual(example(report, cachedInputTokens, partial), {
      reported,
      price: missingPrice
    });
  }
  assert.throws(() => example(report, reported.input + 1, rates), /invalid cached input count/);
});

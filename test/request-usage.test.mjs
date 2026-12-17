import assert from 'node:assert/strict';
import test from 'node:test';
import { projectRequestUsage } from '../src/gui-host/owner-request-usage.mts';
import { createGeminiFreeGateway, GEMINI_FREE_MODEL } from '../src/providers/gemini-free.mts';
import { captureProviderUsage, originalProviderUsage } from '../src/providers/request-usage.mts';

const ticket = (ordinal, receipt, state = 'completed') => ({
  ticketId: 'ticket-' + ordinal,
  reservationId: 'reservation-' + ordinal,
  modelOrdinal: ordinal,
  state,
  usageReceipt: receipt
});
function returned(
  ordinal,
  usage,
  protocol = 'chat-completions',
  model = 'sample',
  provider = 'first'
) {
  const proposal = {},
    reservation = {};
  captureProviderUsage(proposal, reservation, protocol, model, usage, provider);
  const result = originalProviderUsage(proposal, reservation);
  return ticket(ordinal, result && { kind: 'reported', ...result });
}
test('a proposal and its original reservation, not observer events, supply exactly one receipt', () => {
  const reservation = {},
    proposal = {};
  const usage = { prompt_tokens: 3, completion_tokens: 0, recipient: 'not a usage counter' };
  captureProviderUsage(proposal, reservation, 'chat-completions', 'example', usage);
  usage.prompt_tokens = 77;
  assert.equal(originalProviderUsage({ ...proposal }, reservation), undefined);
  assert.equal(originalProviderUsage(proposal, { ...reservation }), undefined);
  assert.equal(originalProviderUsage({ usage }, reservation), undefined);
  const result = originalProviderUsage(proposal, reservation);
  assert.equal(result.input, 3);
  assert.equal(result.output, 0);
  assert.equal(result.total, null);
  assert.ok(Object.isFrozen(result));
  assert.equal(originalProviderUsage(proposal, reservation), undefined);
});
test('only comparable fields aggregate; partial coverage, missing counts and valid zero stay distinct', () => {
  const a = returned(1, { prompt_tokens: 3, completion_tokens: 0 });
  const b = returned(2, { prompt_tokens: 2, total_tokens: 17, completion_tokens: '15' });
  const c = returned(3, { prompt_tokens: -1, completion_tokens: Infinity, total_tokens: 0.5 });
  const other = returned(4, { prompt_tokens: 9 }, 'chat-completions', 'other');
  const alt = returned(5, { prompt_tokens: 10 }, 'responses');
  const vendor = returned(6, { prompt_tokens: 11 }, 'chat-completions', 'sample', 'second');
  const result = projectRequestUsage([a, b, c, other, alt, vendor, structuredClone(a)]);
  assert.deepEqual(result.groups[0], {
    protocol: 'chat-completions',
    reported: 2,
    tokens: { input: 5, output: 0, total: 17 },
    coverage: { input: 2, output: 1, total: 1 }
  });
  assert.equal(result.rows.length, 6);
  assert.equal(result.reported, 5);
  assert.deepEqual(
    result.groups.map((g) => g.tokens.input),
    [5, 9, 10, 11]
  );
  assert.equal(result.groups[1].tokens.total, null);
  assert.deepEqual(result.rows[2], { ordinal: 3, state: 'unreported' });
  assert.doesNotMatch(JSON.stringify(result), /modelKey|ticketId|reservationId|sample|other/);
  assert.throws(
    () => projectRequestUsage([a, { ...a, state: 'unknown' }]),
    /REQUEST_USAGE_CONFLICT/
  );
  assert.throws(
    () => projectRequestUsage([a, returned(7, { prompt_tokens: Number.MAX_SAFE_INTEGER })]),
    /REQUEST_USAGE_RANGE/
  );
});
test('a missing ticket or a remote cancellation is not a proven pre-dispatch refusal', () => {
  const result = projectRequestUsage([
    null,
    ticket(2, undefined, 'cancelled'),
    ticket(3, undefined, 'dispatched'),
    ticket(4, { kind: 'never-sent' }, 'cancelled'),
    ticket(5, undefined, 'queued'),
    ticket(6, undefined, 'admitted')
  ]);
  assert.deepEqual(
    result.rows.map((r) => r.state),
    ['unknown', 'unknown', 'unknown', 'never-sent', 'waiting', 'waiting']
  );
  assert.deepEqual(result.groups, []);
  const gemini = returned(1, { promptTokens: 5, totalTokenCount: 11 }, 'gemini');
  assert.deepEqual(projectRequestUsage([gemini]).groups[0].tokens, {
    input: 5,
    output: null,
    total: 11
  });
});
test('Gemini counts completion and thoughts without manufacturing an absent total', async () => {
  const reservation = { modelOrdinal: 1 };
  const publicPrompt = 'Compare two synthetic observations.';
  const gateway = createGeminiFreeGateway({
    publicPrompt,
    apiKey: 'AIza' + 'A'.repeat(32),
    authorization: { approvedPublicOnly: true, freeProjectVerified: true },
    fetchImpl: async () =>
      Response.json({
        modelVersion: GEMINI_FREE_MODEL,
        candidates: [
          {
            finishReason: 'STOP',
            content: { role: 'model', parts: [{ text: 'Synthetic notes.' }] }
          }
        ],
        usageMetadata: { promptTokenCount: 17, candidatesTokenCount: 2, thoughtsTokenCount: 3 }
      })
  });
  const proposal = await gateway.next({
    messages: [{ role: 'user', content: publicPrompt }],
    tools: [],
    reservation
  });
  const receipt = originalProviderUsage(proposal, reservation);
  const view = projectRequestUsage([ticket(1, { kind: 'reported', ...receipt })]);
  assert.deepEqual(view.groups, [
    {
      protocol: 'gemini',
      reported: 1,
      tokens: { input: 17, output: 5, total: null },
      coverage: { input: 1, output: 1, total: 0 }
    }
  ]);
});

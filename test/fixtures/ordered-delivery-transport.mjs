// Local-only transport for the existing Project/Recovery CLI. The .invalid
// endpoint and its placeholder cannot reach a real provider from these tests.
import assert from 'node:assert/strict';
import { sha256 } from '../../src/artifacts/source.mts';

export const orderedEndpoint = 'https://ordered-fixture.invalid/v1/chat/completions';
export const orderedSource = 'Original synthetic ordered delivery evidence.\n';
export const orderedBody = 'First synthetic section preserves the original source [1].';
export const orderedFinal = 'Both synthetic sections were saved.';
export const orderedKeyName = 'ORDERED_DELIVERY_FIXTURE_KEY';
export const orderedKey = 'only-a-local-fixture';

const call = (id, name, args) => ({
  tool_calls: [{ type: 'function', id, function: { name, arguments: JSON.stringify(args) } }]
});

export function orderedFetch({ next } = {}) {
  return async (url, request) => {
    assert.equal(String(url), orderedEndpoint);
    const { messages, tools } = JSON.parse(request.body);
    assert.ok(tools.some(({ function: item }) => item.name === 'send_answer_part'));
    if (tools.some(({ function: item }) => item.name === 'public_web_read'))
      assert.fail('fixture must not have external web tools');
    const results = new Map(
      messages
        .filter((m) => m.role === 'tool')
        .map((m) => [m.tool_call_id, JSON.parse(m.content).value])
    );
    const read = results.get('read');
    const stage = !read
      ? 'read'
      : !results.has('part-one')
        ? 'part-one'
        : !results.has('part-two')
          ? 'part-two'
          : !results.has('report')
            ? 'report'
            : 'final';
    await next?.(stage);
    let message;
    if (stage === 'read')
      message = call('read', 'read_page', {
        documentId: 'text:' + sha256(orderedSource),
        page: 1
      });
    else if (stage === 'part-one' || stage === 'part-two')
      message = call(stage, 'send_answer_part', {
        partId: stage,
        text:
          stage === 'part-one' ? orderedBody : 'A later section keeps the earlier bytes intact.',
        sourceRefs: [read.sourceId],
        chartCallIds: []
      });
    else if (stage === 'report')
      message = call('report', 'save_report', {
        text: '# Synthetic persisted report\n\nOriginal source [1].',
        sourceIds: [read.sourceId]
      });
    else message = { content: orderedFinal };
    return Response.json({
      choices: [
        {
          message: { role: 'assistant', ...message },
          finish_reason: message.tool_calls ? 'tool_calls' : 'stop'
        }
      ]
    });
  };
}

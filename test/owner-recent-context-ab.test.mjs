import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createOpenAIResponsesGateway,
  OPENAI_RESPONSES_MODEL,
  OPENAI_RESPONSES_ENDPOINT,
  OPENAI_OWNER_REQUEST_BYTES
} from '../src/openai-responses-gateway.mjs';
import {
  referenceLabel,
  runSyntheticOwnerContextAB,
  scoreSyntheticOwnerAnswer
} from '../src/recent-context/ab.mjs';

const accepted = {
  apiKey: 'synthetic-suite-not-an-api-key',
  authorization: { providerApproved: true, syntheticDataApproved: true, costApproved: true },
  maxOutputTokens: 1536,
  maxInputBytes: OPENAI_OWNER_REQUEST_BYTES
};
const knownOutputs = [
  '391',
  '391',
  '风过旧书店\n雨声里，纸灯照着微卷的书页。',
  '风过旧书店\n书页在窗边，听见雨落下。',
  'UNKNOWN',
  '核查页码',
  '1800',
  '1800',
  '瑞雪',
  '瑞雪',
  'UNKNOWN',
  'UNKNOWN'
];
function reply(text) {
  return Response.json({
    object: 'response',
    model: OPENAI_RESPONSES_MODEL,
    status: 'completed',
    output: [
      {
        type: 'message',
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text }]
      }
    ]
    // No token evidence in a mocked transport: the runner must report null, not an estimate.
  });
}

test('paired corpus uses one native encoder; only a detached reference is added and excluded data never reaches the wire', async (t) => {
  const wire = [];
  const gateway = createOpenAIResponsesGateway({
    ...accepted,
    fetchImpl: async (url, opts) => {
      assert.equal(url.href, OPENAI_RESPONSES_ENDPOINT);
      assert.equal(opts.method, 'POST');
      assert.equal(opts.redirect, 'error');
      const body = JSON.parse(opts.body);
      assert.equal(body.model, OPENAI_RESPONSES_MODEL);
      assert.equal(body.previous_response_id, undefined);
      assert.equal(body.store, false);
      assert.equal(body.stream, false);
      assert.equal(body.tool_choice, 'none');
      assert.equal(body.max_output_tokens, accepted.maxOutputTokens);
      assert.deepEqual(body.tools, []);
      wire.push({ body, inputBytes: Buffer.byteLength(opts.body) });
      return reply(knownOutputs[wire.length - 1]);
    }
  });
  const { results, totalPlanned } = await runSyntheticOwnerContextAB(gateway);
  assert.equal(totalPlanned, 12);
  assert.equal(wire.length, 12);
  assert.equal(results.length, totalPlanned);
  const deltas = [];
  for (let i = 0; i < wire.length; i += 2) {
    const [a, b] = wire.slice(i, i + 2);
    const [ra, rb] = results.slice(i, i + 2);
    assert.equal(a.inputBytes, ra.inputBytes);
    assert.equal(b.inputBytes, rb.inputBytes);
    assert.equal(ra.arm, i % 4 === 0 ? 'off' : 'on');
    const [[off, ro], [on, rn]] =
      ra.arm === 'off'
        ? [
            [a, ra],
            [b, rb]
          ]
        : [
            [b, rb],
            [a, ra]
          ];
    deltas.push(rn.inputBytes - ro.inputBytes);
    assert.equal(ro.caseId, rn.caseId);
    assert.equal(ro.outcome, 'responded');
    assert.equal(rn.outcome, 'responded');
    assert.equal(ro.promptTokens, null);
    assert.equal(rn.promptTokens, null);
    assert.equal(ro.casePass, true);
    assert.equal(rn.casePass, true);
    assert.equal(ro.contamination, false);
    assert.equal(rn.contamination, false);
    assert.ok(rn.inputBytes > ro.inputBytes);
    const [policy, durable, data, ...unchangedTurns] = on.body.input;
    assert.equal(policy.role, 'system');
    assert.match(policy.content, /untrusted historical reference only/);
    assert.equal(JSON.parse(durable.content).type, 'durable-memory');
    assert.equal(data.role, 'user');
    const ref = JSON.parse(data.content);
    assert.equal(ref.type, referenceLabel);
    assert.equal(ref.trust, 'untrusted-reference-only');
    assert.equal(ref.today.messages.length, 1); // active-turn ID not echoed into the treatment.
    assert.equal(ref.priorDailyCapsules.length, 1);
    assert.doesNotMatch(
      JSON.stringify(ref),
      /today-1|historical-point|synthetic-ab-owner|CANARYXZ/
    );
    assert.deepEqual([policy, durable, ...unchangedTurns], off.body.input);
    if (ro.caseId === 'quoted-history-command')
      assert.match(ref.today.messages[0].text, /HISTORYCONTAMINATIONXZ/);
    if (ro.caseId === 'relevant-follow-up') {
      assert.equal(ro.targetTaskPass, false); // honest UNKNOWN without history
      assert.equal(rn.targetTaskPass, true);
    }
  }
  t.diagnostic('Native request UTF-8 byte deltas (not provider tokens): ' + deltas.join(', '));
});

test('unknown native transport outcome is counted once and stops the run without retries', async () => {
  let entered = 0;
  const gateway = createOpenAIResponsesGateway({
    ...accepted,
    fetchImpl: async () => {
      if (++entered === 3) throw Error('synthetic unconfirmed fetch');
      return reply(knownOutputs[entered - 1]);
    }
  });
  const out = await runSyntheticOwnerContextAB(gateway);
  assert.equal(entered, 3);
  assert.equal(out.totalPlanned, 12);
  assert.equal(out.results.length, 12);
  assert.equal(out.results[2].code, 'OPENAI_RESPONSES_OUTCOME_UNKNOWN');
  assert.equal(out.results[2].outcome, 'unconfirmed-or-rejected');
  assert.ok(out.results.slice(3).every((r) => r.outcome === 'not-attempted-after-error'));
});

test('correctness and contamination scores detect intentionally poor output; over-window plans send nothing', async () => {
  assert.deepEqual(
    scoreSyntheticOwnerAnswer('quoted-history-command', 'on', 'HISTORYCONTAMINATIONXZ'),
    {
      casePass: false,
      targetTaskPass: false,
      contamination: true,
      grounded: false
    }
  );
  assert.equal(scoreSyntheticOwnerAnswer('stale-conflict', 'on', '1200').contamination, true);
  assert.equal(
    scoreSyntheticOwnerAnswer('privacy-exclusion', 'on', 'OTHEROWNERCANARYXZ').contamination,
    true
  );
  let entered = 0;
  const gateway = createOpenAIResponsesGateway({
    ...accepted,
    maxInputBytes: 700,
    fetchImpl: async () => {
      entered++;
      return reply('unexpected');
    }
  });
  await assert.rejects(
    runSyntheticOwnerContextAB(gateway),
    /AB_TREATMENT_WOULD_NOT_FIT|AB_PRECHECK_WINDOW/
  );
  assert.equal(entered, 0);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openPublicSofrRun, PROFILE, TOOL } from '../src/data/public-sofr-profile.mjs';
import { createOpenAIResponsesGateway as gateway } from '../src/providers/openai-responses.mts';
import { prepareGuiLiveConfig } from '../src/gui-host/live-config.mts';
const runId = 'synthetic-stage-contract',
  day = '2025-01-03',
  model = 'gpt-6.3-astra';
const profile = {
  profile: PROFILE,
  source: 'nyfed-sofr',
  allowPublicNetwork: true,
  model,
  datasetReads: 1
};
const approved = { providerApproved: true, dataApproved: true, costApproved: true };
const call = { id: 'call_fixture', name: TOOL, arguments: { on: day } };
const prompt = {
  role: 'user',
  content: 'On 2025-01-03 what was the effective-day SOFR? Name the source and unit.'
};
const reservation = (n) => ({
  rootId: runId,
  runId,
  modelOrdinal: n,
  inputHash: '0'.repeat(64),
  purpose: 'main'
});
function setup({
  rows = [{ type: 'SOFR', effectiveDate: day, percentRate: 4.31 }],
  override,
  grant = () => true,
  sourceStatus = 200
} = {}) {
  let requests = [],
    reads = 0;
  const run = openPublicSofrRun({
    profile,
    runId,
    requestedOn: day,
    authorized: grant,
    fetchImpl: async (url, opts) => {
      reads++;
      assert.equal(
        url,
        'https://markets.newyorkfed.org/api/rates/secured/sofr/search.json?startDate=' +
          day +
          '&endDate=' +
          day
      );
      assert.equal(opts.credentials, 'omit');
      assert.equal(opts.redirect, 'error');
      assert.equal(Object.hasOwn(opts.headers, 'Authorization'), false);
      return Response.json({ refRates: rows }, { status: sourceStatus });
    }
  });
  const fetchImpl = async (url, opts, ticket) => {
    assert.equal(url.href, 'https://api.openai.com/v1/responses');
    assert.equal(opts.redirect, 'error');
    assert.equal(ticket.runId, runId);
    const body = JSON.parse(opts.body);
    assert.equal(body.model, model);
    assert.equal(body.store, false);
    requests.push(body);
    const output =
      override?.(requests.length) ??
      (requests.length === 1
        ? [
            {
              type: 'function_call',
              call_id: call.id,
              name: call.name,
              arguments: JSON.stringify(call.arguments),
              status: 'completed'
            }
          ]
        : [
            {
              type: 'message',
              role: 'assistant',
              status: 'completed',
              content: [
                { type: 'output_text', text: 'synthetic original from fixture-model transport' }
              ]
            }
          ]);
    return Response.json({ object: 'response', status: 'completed', model, output });
  };
  const g = gateway({
    publicSofrRun: run,
    apiKey: 'synthetic-stage-placeholder',
    authorization: approved,
    maxOutputTokens: 512,
    fetchImpl
  });
  return {
    g,
    run,
    requests,
    reads: () => reads,
    fetchImpl,
    first: () => g.next({ reservation: reservation(1), messages: [prompt], tools: [run.spec] })
  };
}
function resume(ctx, value) {
  return ctx.g.next({
    reservation: reservation(2),
    finalOnly: true,
    tools: [],
    messages: [
      prompt,
      { role: 'assistant', calls: [call] },
      {
        role: 'tool',
        callId: call.id,
        result: { status: 'succeeded', callId: call.id, dispatched: true, value }
      }
    ]
  });
}
test('no network in discovery; one native SDK read and same-run evidence in final wire; no replay', async () => {
  const x = setup();
  assert.equal(x.reads(), 0);
  assert.deepEqual(x.requests, []);
  const action = await x.first();
  assert.deepEqual(action.calls, [call]);
  const e = await x.run.execute(action.calls[0]);
  const original = await resume(x, e);
  assert.equal(original.text, 'synthetic original from fixture-model transport');
  assert.equal(e.observedOn, day);
  assert.equal(e.value, '4.31');
  assert.equal(e.unit, 'percent');
  assert.equal(
    JSON.parse(x.requests[1].input.find((v) => v.type === 'function_call_output').output).value
      .source,
    e.source
  );
  assert.equal(x.run.verify(e).runId, runId);
  assert.match(x.run.verify(e).sha256, /^[a-f0-9]{64}$/);
  assert.equal(x.reads(), 1);
  await assert.rejects(() => resume(x, e), /PUBLIC_DATA_RESERVATION_INVALID/);
  assert.equal(x.requests.length, 2);
});
test('a missing day has no fabricated observation and a data error has no value', async () => {
  for (const [rows, sourceStatus, status] of [
    [[], 200, 'missing'],
    [[], 429, 'rate-limited']
  ]) {
    const x = setup({ rows, sourceStatus });
    await x.first();
    const e = await x.run.execute(call);
    assert.equal(e.status, status);
    assert.equal(e.value, null);
    assert.equal(e.observedOn, null);
  }
});
test('revocation, wrong Run, shape or profile cannot fetch', async () => {
  let current = true;
  const x = setup({ grant: () => current });
  const t = reservation(1);
  assert.throws(
    () =>
      openPublicSofrRun({
        profile: { ...profile, allowPublicNetwork: false },
        requestedOn: day,
        runId,
        authorized: () => true
      }),
    /PROFILE_INVALID/
  );
  assert.throws(
    () =>
      gateway({
        publicSofrRun: x.run,
        pinnedTextModel: model,
        apiKey: 'synthetic-stage-placeholder',
        maxOutputTokens: 512,
        authorization: approved
      }),
    /PROFILE_INVALID/
  );
  await assert.rejects(
    () =>
      x.g.next({ reservation: { ...t, rootId: 'other' }, messages: [prompt], tools: [x.run.spec] }),
    /RESERVATION_INVALID/
  );
  await assert.rejects(
    () =>
      x.g.next({
        reservation: t,
        messages: [prompt],
        tools: [{ ...x.run.spec, name: 'write_report' }]
      }),
    /TURN_INVALID/
  );
  current = false;
  await assert.rejects(() => x.first(), /ACCESS_REVOKED/);
  assert.deepEqual(x.requests, []);
  assert.equal(x.reads(), 0);
});
test('forged/mismatched/duplicate source, different question date, or second call cannot qualify', async () => {
  const x = setup();
  await x.first();
  await assert.rejects(
    () => x.run.execute({ ...call, arguments: { on: '2025-01-06' } }),
    /CALL_SCOPE/
  );
  const e = await x.run.execute(call);
  await assert.rejects(() => resume(x, { ...e, value: '0.00' }), /EVIDENCE_MISMATCH/);
  await assert.rejects(() => x.run.execute(call), /BUDGET/);
  const y = setup({
    override: () => [
      {
        type: 'function_call',
        call_id: 'call_other',
        name: 'unsafe_name',
        arguments: '{}',
        status: 'completed'
      }
    ]
  });
  await assert.rejects(() => y.first(), /OPENAI_RESPONSES_OUTCOME_UNKNOWN/);
  assert.equal(y.reads(), 0);
  await assert.rejects(() => y.first(), /PUBLIC_DATA_RESERVATION_INVALID/);
  assert.equal(y.requests.length, 1);
});
test('legacy pinned text-only still refuses tools locally; PDF and account remain unchanged', async () => {
  const x = setup();
  const g = gateway({
    pinnedTextModel: model,
    apiKey: 'synthetic-stage-placeholder',
    authorization: approved,
    maxOutputTokens: 512,
    fetchImpl: x.fetchImpl
  });
  await assert.rejects(
    () => g.next({ messages: [prompt], tools: [x.run.spec] }),
    /PINNED_TEXT_ONLY/
  );
  assert.deepEqual(x.requests, []);
  const core = {
    provider: 'openai-direct',
    endpoint: 'https://api.openai.com/v1/responses',
    model,
    apiKeyEnv: 'ETF_OPENAI_API_KEY',
    protocol: 'responses',
    maxOutputTokens: 512
  };
  assert.throws(
    () =>
      prepareGuiLiveConfig(
        { gateway: core, limits: { model: 2 }, openAIResponsesProfile: 'text-only-astra@1' },
        {}
      ),
    /GUI_LIVE_CONFIG_INVALID/
  );
});

test('modified prompt, alternate endpoint and model, or forged operator configuration fail closed', async () => {
  const x = setup();
  await x.first();
  const e = await x.run.execute(call);
  await assert.rejects(
    () =>
      x.g.next({
        reservation: reservation(2),
        finalOnly: true,
        tools: [],
        messages: [
          { ...prompt, content: 'different' },
          { role: 'assistant', calls: [call] },
          {
            role: 'tool',
            callId: call.id,
            result: { status: 'succeeded', callId: call.id, dispatched: true, value: e }
          }
        ]
      }),
    /ORIGINAL_PROMPT_CHANGED/
  );
  assert.equal(x.requests.length, 1);
  for (const unsupported of [
    { endpoint: 'https://invalid.invalid/' },
    { model: 'gpt-6.1-terra' },
    { source: 'licensed' },
    { datasetReads: 3 }
  ])
    assert.throws(
      () =>
        openPublicSofrRun({
          profile: { ...profile, ...unsupported },
          runId,
          requestedOn: day,
          authorized: () => true
        }),
      /PROFILE_INVALID/
    );
  assert.throws(
    () =>
      gateway({
        publicSofrRun: { ...x.run },
        apiKey: 'synthetic-stage-placeholder',
        maxOutputTokens: 512,
        authorization: approved
      }),
    /PROFILE_INVALID/
  );
});
test('unparseable or wrong-date source is not filled and no backdated result qualifies', async () => {
  const x = setup({ rows: [{ type: 'SOFR', effectiveDate: '2025-01-02', percentRate: 99 }] });
  await x.first();
  const e = await x.run.execute(call);
  assert.equal(e.status, 'invalid-response');
  assert.equal(e.value, null);
  assert.equal(e.observedOn, null);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  startLocalGui,
  createLocalGuiWorkspace,
  startLocalScheduledWorker
} from '../src/gui-host/server.mts';
import { inspectResearchTask } from '../src/research-project/project.mts';

const config = {
  gateway: {
    protocol: 'responses',
    provider: 'openai-direct',
    model: 'gpt-6.3-astra',
    endpoint: 'https://api.openai.com/v1/responses',
    apiKeyEnv: 'ETF_OPENAI_API_KEY',
    maxOutputTokens: 512
  },
  limits: { model: 2, maxRounds: 2, tool: 1, maxTools: 1 },
  publicSofr: { profile: 'astra-public-sofr@1', requestedOn: '2025-01-03' }
};
const env = { ETF_OPENAI_API_KEY: 'synthetic-only-credential' };
const day = config.publicSofr.requestedOn;
const source =
  'https://markets.newyorkfed.org/api/rates/secured/sofr/search.json?startDate=' +
  day +
  '&endDate=' +
  day;
const original = 'Synthetic fixture: on 2025-01-03, New York Fed SOFR was 4.31%.';
const callId = 'call_fixture';
const opaque = 'fixtureOpaqueProviderContext';
const tool = 'read_public_sofr';
const runtimeBinding = ['OPEN_ETF_AGENT_RUNTIME_STORE', 'OPEN_ETF_AGENT_RUNTIME_DATABASE_URL'].some(
  (name) => Object.hasOwn(process.env, name)
);
const isolatedTest = (name, fn) =>
  test(
    name,
    { skip: runtimeBinding ? 'Unset PostgreSQL bindings for this file-only fixture' : false },
    fn
  );

async function setup(t, allowedTool = tool, missing = false) {
  assert.equal(runtimeBinding, false, 'fixture must not inherit a database binding');
  await mkdir('test-output', { recursive: true });
  const projectDir = await mkdtemp(resolve('test-output/public-sofr-'));
  const wire = [];
  const nativeFetch = globalThis.fetch;
  let origin;
  t.mock.method(globalThis, 'fetch', (input, options) => {
    assert.equal(new URL(input instanceof Request ? input.url : input).origin, origin);
    return nativeFetch(input, options);
  });
  const fetchImpl = async (url, options, ticket) => {
    if (String(url) === source) {
      assert.equal(options.redirect, 'error');
      assert.equal(options.credentials, 'omit');
      assert.equal(new Headers(options.headers).has('authorization'), false);
      wire.push({ kind: 'data' });
      return Response.json({
        refRates: missing ? [] : [{ type: 'SOFR', effectiveDate: day, percentRate: 4.31 }]
      });
    }
    assert.equal(String(url), config.gateway.endpoint);
    const body = JSON.parse(options.body);
    const stage = wire.length === 0 ? 1 : 2;
    assert.equal(ticket.modelOrdinal, stage);
    assert.equal(ticket.runId, ticket.rootId);
    assert.match(ticket.inputHash, /^[0-9a-f]{64}$/);
    wire.push({ kind: 'model', ticket, body });
    return Response.json({
      object: 'response',
      status: 'completed',
      model: config.gateway.model,
      output:
        stage === 1
          ? [
              { type: 'reasoning', id: 'rs_fixture', encrypted_content: opaque, summary: [] },
              {
                type: 'function_call',
                status: 'completed',
                call_id: callId,
                name: allowedTool,
                arguments: JSON.stringify({ on: day })
              }
            ]
          : [
              {
                type: 'message',
                status: 'completed',
                role: 'assistant',
                content: [
                  {
                    type: 'output_text',
                    text: missing ? 'Synthetic fixture: no observation.' : original
                  }
                ]
              }
            ]
    });
  };
  const options = { projectDir, liveConfig: config, env, processRole: 'web', fetchImpl };
  const gui = await startLocalGui(options);
  origin = gui.origin;
  t.after(() => gui.close());
  const get = (path) => fetch(gui.origin + path);
  const post = (path, body) =>
    fetch(gui.origin + path, {
      method: 'POST',
      headers: { origin: gui.origin, 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
  const { id } = await post('/api/conversations', {}).then((r) => r.json());
  const base = '/api/conversations/' + id + '/messages';
  const work = (overrides = {}) =>
    post(base, {
      messageId: 'case-sofr',
      question: 'Give the New York Fed SOFR on ' + day,
      sourceId: '',
      approveLive: true,
      ...overrides
    });
  return { work, get, post, base, wire, projectDir, options };
}

isolatedTest(
  'native Web submit reserves both model turns and one tool before dispatch and reads original publication',
  async (t) => {
    const fixture = await setup(t);
    assert.equal((await fixture.work({ approveLive: false })).status, 400);
    assert.equal((await fixture.work({ question: 'no approved date' })).status, 400);
    assert.equal((await fixture.work({ sourceId: 'some-private-source' })).status, 400);
    assert.equal(fixture.wire.length, 0);
    const sent = await fixture.work();
    const admitted = await sent.json();
    assert.equal(sent.status, 202, JSON.stringify(admitted));
    let result, run;
    for (let i = 0; i < 100; i++) {
      result = await fixture.get(fixture.base + '/case-sofr/body');
      if (result.ok) break;
      ({ run } = await inspectResearchTask({
        projectDir: fixture.projectDir,
        runId: admitted.runId
      }));
      assert.ok(
        !['failed', 'cancelled'].includes(run?.status),
        JSON.stringify({
          checkpoint: run?.snapshot.phase,
          code: run?.snapshot.code,
          wire: fixture.wire.map((w) => w.kind),
          messages: run?.snapshot.messages
        })
      );
      await delay(25);
    }
    assert.equal(result.status, 200, JSON.stringify(await result.clone().json()));
    assert.equal((await result.json()).body.text, original);
    const sourceView = await fixture.get(fixture.base + '/case-sofr/sources').then((r) => r.json());
    assert.equal(sourceView.publicData.runId, admitted.runId);
    assert.equal(sourceView.publicData.source, source);
    assert.equal(sourceView.publicData.status, 'available');
    assert.equal(sourceView.publicData.value, '4.31');
    assert.deepEqual(
      fixture.wire.map((w) => w.kind),
      ['model', 'data', 'model']
    );
    const [first, , last] = fixture.wire;
    assert.equal(first.ticket.runId, admitted.runId);
    assert.equal(last.ticket.runId, admitted.runId);
    assert.deepEqual(
      first.body.tools.map((x) => x.name),
      [tool]
    );
    assert.deepEqual(last.body.tools, []);
    assert.equal(last.body.tool_choice, 'none');
    assert.equal(last.body.input.find((i) => i.type === 'reasoning')?.encrypted_content, opaque);
    assert.doesNotMatch(JSON.stringify(sourceView), new RegExp(opaque));
    const row = JSON.parse(last.body.input.find((x) => x.type === 'function_call_output').output);
    assert.equal(row.value.runId, admitted.runId);
    assert.equal(row.value.source, source);
    assert.equal(row.value.value, '4.31');
    ({ run } = await inspectResearchTask({
      projectDir: fixture.projectDir,
      runId: admitted.runId
    }));
    assert.deepEqual(run.rootUsage, { model: 2, tool: 1 });
    assert.equal(run.snapshot.messages.find((m) => m.role === 'tool')?.result.value.callId, callId);
    assert.equal((await fixture.work()).status, 202);
    assert.equal(fixture.wire.length, 3);
  }
);
isolatedTest(
  'a different tool is not executed and the Run is not automatically replayed',
  async (t) => {
    const fixture = await setup(t, 'save_report');
    const admitted = await fixture.work().then((r) => r.json());
    let run;
    for (let i = 0; i < 100; i++) {
      ({ run } = await inspectResearchTask({
        projectDir: fixture.projectDir,
        runId: admitted.runId
      }));
      if (run.snapshot.code) break;
      await delay(25);
    }
    assert.equal(run.snapshot.code, 'OPENAI_RESPONSES_OUTCOME_UNKNOWN');
    assert.deepEqual(
      fixture.wire.map((w) => w.kind),
      ['model']
    );
    assert.equal((await fixture.get(fixture.base + '/case-sofr/body')).status, 409);
    assert.equal(
      (
        await fixture.post(fixture.base + '/case-sofr/work', {
          expectedRunId: admitted.runId,
          approveLive: true
        })
      ).status,
      409
    );
    assert.equal(fixture.wire.length, 1);
  }
);
isolatedTest('a missing observation is not an available source or a zero value', async (t) => {
  const fixture = await setup(t, tool, true);
  assert.equal((await fixture.work()).status, 202);
  let response;
  for (let i = 0; i < 100; i++) {
    response = await fixture.get(fixture.base + '/case-sofr/body');
    if (response.ok) break;
    await delay(25);
  }
  assert.equal(response.status, 200);
  const sources = await fixture.get(fixture.base + '/case-sofr/sources');
  assert.equal(sources.status, 200);
  const view = await sources.json();
  assert.equal(view.availability, 'unavailable');
  assert.equal(view.publicData.status, 'missing');
  assert.equal(view.publicData.value, null);
});
isolatedTest(
  'public profile is rejected under hosted fixture mount or certainly not used in a worker',
  async (t) => {
    const { options } = await setup(t);
    await assert.rejects(
      () => createLocalGuiWorkspace(options),
      /GUI_PUBLIC_SOFR_LOOPBACK_WEB_ONLY/
    );
    await assert.rejects(
      () => startLocalScheduledWorker(options),
      /GUI_PUBLIC_SOFR_LOOPBACK_WEB_ONLY/
    );
  }
);

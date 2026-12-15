import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { prepareGuiLiveConfig } from '../src/gui-host/live-config.mts';
import { startLocalGui } from '../src/gui-host/server.mts';
import {
  inspectResearchRequests,
  inspectResearchTask,
  submitResearchTask
} from '../src/research-project/project.mts';
import {
  OPENCODE_GO_CURRENT_ENDPOINT,
  OPENCODE_GO_OWNER_PROVIDER
} from '../src/providers/chat.mts';
import {
  OPENAI_RESPONSES_ENDPOINT,
  OPENAI_RESPONSES_MODEL
} from '../src/providers/openai-responses.mts';

const env = {
  ETF_GUI_PROVIDER_KEY: 'fixture-go-only',
  ETF_OPENAI_API_KEY: 'fixture-openai-only',
  ETF_GUI_CONCURRENT_ADMISSION: '1'
};
const base = {
  gateway: {
    provider: OPENCODE_GO_OWNER_PROVIDER,
    endpoint: OPENCODE_GO_CURRENT_ENDPOINT,
    model: 'glm-5.3-flash',
    apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
  },
  limits: { model: 4 },
  openAIBackup: { profile: 'owner-gpt-6-1-terra@1', maxOutputTokens: 4096, maxAttempts: 8 }
};
const first = { ...base, chatFirstHop: 'openai-responses@1' };
const ordinary = {
  messageId: 'turn',
  question: 'A synthetic question.',
  researchDepth: 'auto',
  skillId: 'auto'
};
const answer = 'Synthetic answer.';

async function fixture(t, { config = first, outcome = 'ok' } = {}) {
  await mkdir('test-output', { recursive: true });
  const projectDir = await mkdtemp(resolve('test-output/gui-first-'));
  const trace = [];
  const fetchImpl = async (url, init) => {
    if (url.href === OPENCODE_GO_CURRENT_ENDPOINT) {
      if (init.method === 'HEAD') {
        trace.push('probe');
        return new Response(null, { status: 405 });
      }
      trace.push('go');
      assert.equal(init.headers.authorization, 'Bearer ' + env.ETF_GUI_PROVIDER_KEY);
      return Response.json({
        choices: [{ message: { role: 'assistant', content: answer }, finish_reason: 'stop' }]
      });
    }
    assert.equal(url.href, OPENAI_RESPONSES_ENDPOINT);
    trace.push('openai-responses');
    assert.equal(init.method, 'POST');
    assert.equal(init.headers.authorization, 'Bearer ' + env.ETF_OPENAI_API_KEY);
    if (outcome === 'unknown') return new Response(null, { status: 503 });
    const output = {
      type: 'message',
      role: 'assistant',
      status: 'completed',
      content: [{ type: 'output_text', text: answer }]
    };
    const request = JSON.parse(init.body);
    if (outcome === 'tool' && trace.length === 2)
      assert.ok(
        request.input.some(
          (item) => item.type === 'function_call_output' && item.call_id === 'call_refusal'
        )
      );
    return Response.json({
      object: 'response',
      model: OPENAI_RESPONSES_MODEL,
      status: 'completed',
      output:
        outcome === 'tool' && trace.length === 1
          ? [
              {
                type: 'function_call',
                status: 'completed',
                call_id: 'call_refusal',
                name: 'public_web_read',
                arguments: '{"url":"https://127.0.0.1/synthetic"}'
              }
            ]
          : [output]
    });
  };
  const launch = (liveConfig) =>
    startLocalGui({ projectDir, processRole: 'web', env, liveConfig, fetchImpl });
  let gui = await launch(config);
  t.after(async () => {
    await gui.close();
    await rm(projectDir, { recursive: true, force: true });
  });
  const post = async (path, body, status = 202) => {
    const response = await fetch(gui.origin + path, {
      method: 'POST',
      headers: { origin: gui.origin, 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
    assert.equal(response.status, status);
    return response.json();
  };
  const path = '/api/conversations/' + (await post('/api/conversations', {}, 201)).id;
  const submit = (input = ordinary, status) => post(path + '/messages', input, status);
  const turn = async (input) => {
    const { runId } = await submit(input);
    for (let i = 0; i < 150; i++) {
      const { messages } = await fetch(gui.origin + path).then((r) => r.json());
      const message = messages.find((m) => m.runId === runId);
      if (!message?.working && ['failed', 'completed'].includes(message?.status)) {
        const { run, definition } = await inspectResearchTask({ projectDir, runId });
        const tickets = await inspectResearchRequests({
          projectDir,
          runId,
          reservations: [{ rootId: runId, modelOrdinal: 1 }]
        });
        return { message, run, definition, ticket: tickets[0] };
      }
      await sleep(20);
    }
    assert.fail('Owner chat did not settle');
  };
  return {
    projectDir,
    trace,
    submit,
    turn,
    async restart() {
      await gui.close();
      gui = await launch(base);
    }
  };
}

test('ordinary owner chat selects Responses first with healthy adapters, once even across a policy change', async (t) => {
  const fx = await fixture(t);
  const { message, run, definition, ticket } = await fx.turn();
  assert.equal(message.status, 'completed');
  assert.equal(message.output.answer, answer);
  assert.equal(definition.chatFirstHop, first.chatFirstHop);
  assert.equal(run.rootUsage.model, 1);
  assert.equal(ticket.fallbackModel, OPENAI_RESPONSES_MODEL);
  assert.equal(ticket.state, 'completed');
  await fx.restart();
  assert.equal((await fx.submit()).runId, message.runId);
  assert.deepEqual(fx.trace, ['openai-responses']);
});

test('unknown first-hop delivery is never retried on either adapter or charged twice', async (t) => {
  const fx = await fixture(t, { outcome: 'unknown' });
  const { message, run, ticket } = await fx.turn();
  assert.equal(message.status, 'failed');
  assert.equal(ticket.state, 'unknown');
  assert.equal(run.rootUsage.model, 1);
  await fx.restart();
  assert.equal((await fx.submit()).runId, message.runId);
  assert.deepEqual(fx.trace, ['openai-responses']);
});

test('a tool result continues through the same Responses admission owner', async (t) => {
  const fx = await fixture(t, {
    config: { ...first, connectivity: { web: true } },
    outcome: 'tool'
  });
  const { message, run } = await fx.turn();
  assert.equal(message.status, 'completed');
  assert.equal(run.rootUsage.model, 2);
  assert.deepEqual(fx.trace, ['openai-responses', 'openai-responses']);
});

test('a browser cannot choose the operator route; default and explicit research still use healthy Go', async (t) => {
  for (const config of [base, first]) {
    const fx = await fixture(t, { config });
    await fx.submit({ ...ordinary, chatFirstHop: first.chatFirstHop }, 400);
    const { message, definition } = await fx.turn(
      config === base ? ordinary : { ...ordinary, researchDepth: 'standard' }
    );
    assert.equal(message.status, 'completed');
    assert.equal(definition.chatFirstHop, undefined);
    assert.deepEqual(fx.trace, ['probe', 'go']);
  }
});

test('operator selection requires the configured adapter, credential and independent data approval', async (t) => {
  const { gateway, limits } = base;
  assert.throws(
    () => prepareGuiLiveConfig({ gateway, limits, chatFirstHop: first.chatFirstHop }, env),
    { code: 'GUI_CHAT_FIRST_HOP_INVALID' }
  );
  assert.throws(() => prepareGuiLiveConfig({ ...base, chatFirstHop: 'unsupported' }, env), {
    code: 'GUI_CHAT_FIRST_HOP_INVALID'
  });
  assert.throws(
    () => prepareGuiLiveConfig(first, { ETF_GUI_PROVIDER_KEY: env.ETF_GUI_PROVIDER_KEY }),
    { code: 'OPENAI_RESPONSES_KEY_MISSING' }
  );
  const fx = await fixture(t);
  await assert.rejects(
    submitResearchTask({
      projectDir: fx.projectDir,
      runId: 'unapproved',
      question: ordinary.question,
      sourceManifestSha256: null,
      chatFirstHop: first.chatFirstHop,
      authorization: { providerApproved: true, dataApproved: true, costApproved: true }
    }),
    { code: 'PROJECT_CHAT_FIRST_HOP_SCOPE' }
  );
  assert.deepEqual(fx.trace, []);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createSharedAdmission } from '../src/admission/owner.mts';
import {
  createChatGateway,
  GO_DEEPSEEK_MODEL,
  GO_MIMO_MODEL,
  OPENCODE_GO_CURRENT_ENDPOINT,
  OPENCODE_GO_OWNER_PROVIDER
} from '../src/providers/chat.mts';
import { prepareGuiLiveConfig } from '../src/gui-host/live-config.mts';
import { readTimeline } from '../src/runtime/observe.mts';
import {
  createOpenAIResponsesGateway,
  OPENAI_RESPONSES_ENDPOINT,
  OPENAI_RESPONSES_MODEL
} from '../src/providers/openai-responses.mts';
import { importProjectSources } from '../src/research-project/sources.mts';
import { PUBLICATION_BINDING } from '../src/artifacts/publication.mts';
import {
  createResearchProject,
  inspectResearchCapacity,
  readResearchOutput,
  submitResearchTask,
  workResearchTask
} from '../src/research-project/project.mts';
import { run, submitRun } from '../src/composition/runtime.mts';
import { openSession } from '../src/session/owner.mts';

const apiKey = 'synthetic-local-fixture-key';
const providerError = (status, code) =>
  Response.json({ error: { code, message: 'Sensitive upstream fixture detail' } }, { status });
const modelMissing = () => providerError(404, 'model_not_found');
const rateLimited = () => providerError(429, 'rate_limit_exceeded');
const answer = () =>
  Response.json({
    choices: [
      { message: { role: 'assistant', content: 'Fixture response' }, finish_reason: 'stop' }
    ]
  });
const tool = (id, name, args) =>
  Response.json({
    choices: [
      {
        message: {
          role: 'assistant',
          tool_calls: [
            { id, type: 'function', function: { name, arguments: JSON.stringify(args) } }
          ]
        },
        finish_reason: 'tool_calls'
      }
    ]
  });

async function setup(
  t,
  {
    enabled = true,
    model = 4,
    timeoutMs,
    stream,
    source = false,
    openAI = false,
    goHealth,
    send
  } = {}
) {
  await mkdir('test-output', { recursive: true });
  const projectDir = await mkdtemp(resolve('test-output/model-boundary-'));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const openAIKey = 'synthetic-isolated-backup-key';
  const { config } = prepareGuiLiveConfig(
    {
      gateway: {
        provider: OPENCODE_GO_OWNER_PROVIDER,
        endpoint: OPENCODE_GO_CURRENT_ENDPOINT,
        model: GO_DEEPSEEK_MODEL,
        apiKeyEnv: 'ETF_GUI_PROVIDER_KEY',
        ...(stream === undefined ? {} : { stream })
      },
      limits: { model, ...(timeoutMs === undefined ? {} : { timeoutMs }) },
      ...(enabled ? { goMimoFallback: 'exact-go-model-not-found@1' } : {}),
      ...(openAI
        ? {
            openAIBackup: {
              profile: 'owner-gpt-6-1-terra@1',
              maxOutputTokens: 4096,
              maxAttempts: 1
            }
          }
        : {})
    },
    { ETF_GUI_PROVIDER_KEY: apiKey, ETF_OPENAI_API_KEY: openAIKey }
  );
  const { configSha256 } = await createResearchProject({ directory: projectDir, config });
  let bundle;
  if (source) {
    const path = resolve(projectDir, 'source.md');
    await writeFile(path, 'Synthetic original statement.\n');
    bundle = await importProjectSources({ projectDir, files: [path] });
  }
  const requests = [];
  async function run(runId = 'model-boundary') {
    const identity = { projectDir, runId };
    await submitResearchTask({
      ...identity,
      expectedConfigSha256: configSha256,
      question: 'Synthetic fixture only.',
      sourceManifestSha256: bundle?.manifestSha256 ?? null,
      authorization: {
        providerApproved: true,
        dataApproved: true,
        costApproved: true,
        ...(openAI ? { openAIApproved: true } : {})
      }
    });
    const work = () =>
      workResearchTask({
        ...identity,
        apiKey,
        ...(openAI ? { openAIKey } : {}),
        ...(goHealth ? { goHealth } : {}),
        fetchImpl: async (url, request, reservation) => {
          const body = JSON.parse(request.body);
          const ordinal = requests.push({ url: url.href, model: body.model, reservation });
          return send({
            ordinal,
            url,
            request,
            body,
            reservation,
            documentId: bundle?.catalog.documents[0].id
          });
        }
      });
    const { run: result } = await work();
    const { requests: tickets } = await inspectResearchCapacity(identity);
    const getEvents = async () =>
      (await readTimeline(result.directory)).entries.filter(
        (e) => e.type === 'model_route_boundary'
      );
    return {
      result,
      tickets,
      work,
      getEvents,
      identity,
      readOutput: () => readResearchOutput(identity)
    };
  }
  return { run, requests };
}

function boundaryFacts(events) {
  return events.map(
    ({ modelOrdinal, modelBoundary, modelReason, modelDecision, priorDelivery }) => [
      modelOrdinal,
      modelBoundary,
      modelReason,
      modelDecision,
      priorDelivery
    ]
  );
}

test('exact unsupported-model rejection only switches under the existing grant, with two distinct debits', async (t) => {
  const enabled = await setup(t, {
    send: ({ ordinal }) => (ordinal === 1 ? modelMissing() : answer())
  });
  const successful = await enabled.run();
  assert.equal(successful.result.status, 'completed');
  assert.equal(successful.result.snapshot.answer, 'Fixture response');
  assert.deepEqual(
    enabled.requests.map((r) => r.model),
    [GO_DEEPSEEK_MODEL, GO_MIMO_MODEL]
  );
  assert.deepEqual(
    successful.tickets.map((t) => t.state),
    ['completed', 'completed']
  );
  assert.deepEqual(
    successful.tickets.map((t) => t.modelOrdinal),
    [1, 2]
  );
  assert.equal(new Set(successful.tickets.map((t) => t.ticketId)).size, 2);
  assert.equal(successful.tickets[0].inputHash, successful.tickets[1].inputHash);
  await successful.work();
  assert.equal(enabled.requests.length, 2);
  assert.deepEqual(boundaryFacts(await successful.getEvents()), [
    [1, 'provider-rejected', 'exact-model-not-found', 'switch-after-rejection', 'none']
  ]);

  for (const [options, expected] of [
    [{ enabled: false }, 'stop-route-policy'],
    [{ model: 1 }, 'stop-budget']
  ]) {
    const stopped = await setup(t, { ...options, send: modelMissing });
    const { result, tickets, getEvents } = await stopped.run();
    assert.equal(result.snapshot.gatewayOutcome, 'settled');
    assert.equal(result.rootUsage.model, 1);
    assert.equal(tickets[0].state, 'completed');
    assert.equal(stopped.requests.length, 1);
    assert.deepEqual(boundaryFacts(await getEvents()), [
      [1, 'provider-rejected', 'exact-model-not-found', expected, 'none']
    ]);
  }
});

test('closed CLI diagnostics distinguish exact group throttling from incomplete or unknown 429 replies', async (t) => {
  const cases = [
    [rateLimited, 'completed', 'provider-rejected', 'provider-rate-limited', 'stop-route-policy'],
    [
      () => providerError(429, 'edge-overloaded'),
      'unknown',
      'outcome-unknown',
      'remote-outcome-unknown',
      'stop-unknown'
    ],
    [
      () =>
        Response.json(
          {
            error: { code: 'rate_limit_exceeded', message: 'fixture' },
            choices: [{ delta: { content: 'Unexpected output' } }]
          },
          { status: 429 }
        ),
      'unknown',
      'outcome-unknown',
      'remote-outcome-unknown',
      'stop-unknown'
    ],
    [
      () => {
        throw Object.assign(new Error('Sensitive upstream fixture detail'), {
          code: 'PROVIDER_HTTP_404'
        });
      },
      'unknown',
      'outcome-unknown',
      'remote-outcome-unknown',
      'stop-unknown'
    ]
  ];
  for (const [send, state, boundary, reason, decision] of cases) {
    const f = await setup(t, { send });
    const { result, tickets, work, getEvents } = await f.run();
    assert.equal(result.status, 'failed');
    assert.equal(tickets[0].state, state);
    assert.deepEqual(boundaryFacts(await getEvents()), [[1, boundary, reason, decision, 'none']]);
    await work();
    assert.equal(f.requests.length, 1);
    const cli = spawnSync(process.execPath, ['src/cli.mjs', '--observe', result.directory], {
      encoding: 'utf8'
    });
    assert.equal(cli.status, 0, cli.stderr);
    assert.match(cli.stdout, new RegExp(reason));
    assert.doesNotMatch(
      cli.stdout,
      /Sensitive upstream|synthetic-local-fixture-key|Unexpected output|inputHash|endpoint/
    );
  }
});

test('timeout after dispatch and a stream with unsealed output stay unknown without replay', async (t) => {
  const timeout = await setup(t, {
    timeoutMs: 1000,
    send: ({ request }) =>
      new Promise((resolve, reject) => {
        request.signal.addEventListener('abort', () => reject(request.signal.reason), {
          once: true
        });
      })
  });
  const truncated = await setup(t, {
    stream: true,
    send: () =>
      new Response(
        'data: {"choices":[{"index":0,"delta":{"content":"Unsealed fixture body"}}]}\n\n',
        { headers: { 'content-type': 'text/event-stream' } }
      )
  });
  for (const [f, reason] of [
    [timeout, 'transport-timeout'],
    [truncated, 'provider-output-unsealed']
  ]) {
    const { result, tickets, getEvents, work, identity } = await f.run();
    assert.equal(result.snapshot.gatewayOutcome, 'unknown');
    assert.equal(result.snapshot.answer, '');
    assert.deepEqual(
      tickets.map((r) => r.state),
      ['unknown']
    );
    assert.deepEqual(boundaryFacts(await getEvents()), [
      [1, 'outcome-unknown', reason, 'stop-unknown', 'none']
    ]);
    await work();
    assert.equal(f.requests.length, 1);
    const cold = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import { inspectResearchCapacity, workResearchTask } from './src/research-project/project.mts';
      const [projectDir,runId] = process.argv.slice(1);
      const identity = {projectDir,runId};
      let outbound = 0;
      const {run} = await workResearchTask({...identity,apiKey:'synthetic-cold-reopen',
        fetchImpl(){outbound++;throw new Error('Unexpected outbound attempt');}});
      const {requests} = await inspectResearchCapacity(identity);
      console.log(JSON.stringify({outbound,status:run.status,modelDebit:run.rootUsage.model,tickets:requests.map(entry=>entry.state)}));
    `,
        identity.projectDir,
        identity.runId
      ],
      { encoding: 'utf8' }
    );
    assert.equal(cold.status, 0, cold.stderr);
    assert.deepEqual(JSON.parse(cold.stdout), {
      outbound: 0,
      status: 'failed',
      modelDebit: 1,
      tickets: ['unknown']
    });
  }
});

test('an existing authorization can choose a backup before dispatch but its exhausted admission does not send', async (t) => {
  const f = await setup(t, {
    openAI: true,
    goHealth: {
      async outage() {
        return true;
      },
      observe() {}
    },
    send({ url }) {
      assert.equal(url.href, OPENAI_RESPONSES_ENDPOINT);
      return Response.json({
        object: 'response',
        model: OPENAI_RESPONSES_MODEL,
        status: 'completed',
        output: [
          {
            type: 'message',
            role: 'assistant',
            status: 'completed',
            content: [{ type: 'output_text', text: 'Already authorized backup' }]
          }
        ]
      });
    }
  });
  const first = await f.run('authorized-first');
  assert.equal(first.result.status, 'completed');
  assert.equal(first.result.rootUsage.model, 1);
  assert.deepEqual(boundaryFacts(await first.getEvents()), [
    [
      undefined,
      'not-dispatched',
      'primary-unavailable-before-dispatch',
      'switch-before-dispatch',
      'none'
    ]
  ]);
  const exhausted = await f.run('exhausted-backup');
  assert.equal(exhausted.result.status, 'failed');
  assert.equal(exhausted.result.snapshot.gatewayOutcome, 'settled');
  assert.deepEqual(exhausted.tickets, [null]);
  assert.deepEqual(boundaryFacts(await exhausted.getEvents()), [
    [
      undefined,
      'not-dispatched',
      'primary-unavailable-before-dispatch',
      'switch-before-dispatch',
      'none'
    ],
    [1, 'not-dispatched', 'admission-attempt-limit', 'stop-not-dispatched', 'none']
  ]);
  assert.equal(f.requests.length, 1);
});

test('saved report remains readable across a subsequent rejection, with one execution and no alternate route', async (t) => {
  const text = '# Fixture report\nSynthetic original observations [1].';
  const f = await setup(t, {
    source: true,
    send({ ordinal, body, documentId }) {
      if (ordinal === 1) return tool('read-source', 'read_page', { documentId, page: 1 });
      if (ordinal === 2) {
        const source = JSON.parse(body.messages.find((m) => m.role === 'tool').content);
        return tool('save-original-report', 'save_report', {
          text,
          sourceIds: [(source.value ?? source).sourceId]
        });
      }
      return modelMissing();
    }
  });
  const { result, tickets, getEvents, readOutput, work } = await f.run();
  assert.equal(result.status, 'failed');
  assert.equal(result.snapshot.gatewayOutcome, 'settled');
  assert.deepEqual(
    tickets.map((r) => r.state),
    ['completed', 'completed', 'completed']
  );
  const first = await readOutput();
  assert.equal(first.kind, 'report');
  assert.ok(first.report.text.startsWith(text + '\n\n## Acquired sources'));
  assert.deepEqual(boundaryFacts(await getEvents()), [
    [3, 'provider-rejected', 'exact-model-not-found', 'keep-delivery', 'report']
  ]);
  const { entries } = await readTimeline(result.directory);
  assert.equal(
    entries.filter((e) => e.type === 'tool_result' && e.name === 'save_report' && e.dispatched)
      .length,
    1
  );
  await work();
  const reopened = await readOutput();
  assert.equal(reopened.report.sha256, first.report.sha256);
  assert.equal(reopened.report.text, first.report.text);
  assert.equal(f.requests.length, 3);
  assert.ok(f.requests.every((r) => r.model === GO_DEEPSEEK_MODEL));
});

test('known rejection cannot reopen a tool-capable round after an already dispatched action', async (t) => {
  const f = await setup(t, {
    source: true,
    send: ({ ordinal, documentId }) =>
      ordinal === 1 ? tool('previous-action', 'read_page', { documentId, page: 1 }) : modelMissing()
  });
  const { result, tickets, getEvents } = await f.run();
  assert.equal(result.status, 'failed');
  assert.equal(result.snapshot.gatewayOutcome, 'settled');
  assert.equal(result.rootUsage.tool, 1);
  assert.deepEqual(
    tickets.map((r) => r.state),
    ['completed', 'completed']
  );
  assert.deepEqual(boundaryFacts(await getEvents()), [
    [2, 'provider-rejected', 'exact-model-not-found', 'stop-existing-effects', 'tool-effect']
  ]);
  assert.equal(f.requests.length, 2);
});

test('fallback keeps the original input identity if the next authorized route cannot carry it', async (t) => {
  await mkdir('test-output', { recursive: true });
  const directory = await mkdtemp(resolve('test-output/model-boundary-route-capacity-'));
  const store = await openSession({ directory: resolve(directory, 'session') });
  const go = await createSharedAdmission({
    directory: resolve(directory, 'go'),
    routeId: 'go-fixture'
  });
  const terra = await createSharedAdmission({
    directory: resolve(directory, 'terra'),
    routeId: 'terra-fixture',
    maxAttempts: 1
  });
  t.after(async () => {
    terra.close();
    go.close();
    store.close();
    await rm(directory, { recursive: true, force: true });
  });
  const runId = 'target-capacity';
  const authorization = { providerApproved: true, syntheticDataApproved: true, costApproved: true };
  const sent = [];
  const makeGo = (model) =>
    createChatGateway({
      model,
      provider: OPENCODE_GO_OWNER_PROVIDER,
      endpoint: OPENCODE_GO_CURRENT_ENDPOINT,
      authorization,
      apiKey,
      fetchImpl: async () => {
        sent.push(model);
        return modelMissing();
      }
    });
  const backup = createOpenAIResponsesGateway({
    authorization,
    apiKey,
    maxOutputTokens: 256,
    maxInputBytes: 512,
    fetchImpl: async () => {
      sent.push(OPENAI_RESPONSES_MODEL);
      throw new Error('Unexpected alternate POST');
    }
  });
  const independentFallback = terra.wrap(backup, {
    session: store,
    runId,
    modelRoute: OPENAI_RESPONSES_MODEL
  });
  const gateway = go.wrap(makeGo(GO_DEEPSEEK_MODEL), {
    session: store,
    runId,
    sameGroupFallback: makeGo(GO_MIMO_MODEL),
    independentFallback
  });
  const options = {
    question: 'Synthetic content requiring original input identity. '.repeat(20),
    gateway,
    directResponses: true,
    publication: true,
    allowedTools: [],
    outputRoot: resolve(directory, 'runs'),
    durable: {
      store,
      runId,
      grantId: 'fixture-grant',
      bindings: {
        gateway: {
          mode: 'live',
          provider: OPENCODE_GO_OWNER_PROVIDER,
          protocol: 'chat-completions',
          model: GO_DEEPSEEK_MODEL,
          version: 'fixture'
        },
        plugins: [],
        adapters: [PUBLICATION_BINDING]
      },
      rootLimits: { model: 4, tool: 4 }
    }
  };
  await submitRun(options);
  const result = await run(options);
  const { requests: tickets } = go.snapshot();
  assert.equal(result.status, 'failed');
  assert.equal(result.code, 'PROVIDER_HTTP_404');
  assert.equal(result.gatewayOutcome, 'settled');
  assert.equal(result.rootUsage.model, 2);
  assert.deepEqual(terra.snapshot().requests, []);
  assert.deepEqual(
    tickets.map((r) => r.state),
    ['completed', 'completed']
  );
  assert.deepEqual(sent, [GO_DEEPSEEK_MODEL, GO_MIMO_MODEL]);
  const events = (await readTimeline(result.directory)).entries.filter(
    (e) => e.type === 'model_route_boundary'
  );
  assert.deepEqual(boundaryFacts(events), [
    [1, 'provider-rejected', 'exact-model-not-found', 'switch-after-rejection', 'none'],
    [2, 'provider-rejected', 'exact-model-not-found', 'stop-route-input-limit', 'none']
  ]);
});

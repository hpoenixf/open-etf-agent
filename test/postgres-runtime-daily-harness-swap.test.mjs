import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDailyQuestion } from '../src/conversation/daily-context.mts';
import {
  createResearchProject,
  submitResearchTask,
  workResearchTask,
  inspectResearchTask,
  inspectResearchCapacity,
  readResearchPublication,
  cancelResearchTask
} from '../src/research-project/project.mts';
import { loadProjectSources } from '../src/research-project/sources.mts';
import { dailyHttpWorkspace } from './fixtures/daily-http-workspace.mjs';
import { mockWebNetwork } from './fixtures/web-network.mjs';

const endpoint = 'https://opencode.ai/inference/go/openai/v1/chat/completions';
const url = 'https://example.com/daily-filing';
const html = '<main>Confirmed amount: 12 units.</main>';
const robots = 'https://example.com/robots.txt';
const asOf = '2026-12-14T01:00:00.000Z';
const question = buildDailyQuestion(
  '早报：核查公告 ' + url,
  { date: '2026-12-14', baseline: null },
  null,
  {
    asOf,
    skill: { id: 'brief', version: '1', text: 'Only cite the verified synthetic amount.' }
  }
);
const config = {
  schemaVersion: 'research-project@1',
  capabilities: ['report'],
  gateway: {
    mode: 'live',
    protocol: 'chat-completions',
    provider: 'opencode-go-owner',
    model: 'synthetic-loop',
    endpoint,
    apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
  },
  ownerConnectivity: { web: true },
  limits: { model: 3 }
};
const response = (data, finish_reason) =>
  Response.json({
    choices: [{ message: { role: 'assistant', ...data }, finish_reason }]
  });
const read = (id) => ({
  id,
  type: 'function',
  function: { name: 'public_web_read', arguments: JSON.stringify({ url }) }
});
const serial = 'single-call@1';

test('Daily Project: native → single-call → native keeps original grants, evidence and publication without replay', async (t) => {
  const postgres = !!process.env.OPEN_ETF_TEST_POSTGRES_URL;
  const { projectDir } = await dailyHttpWorkspace(t, { postgres, prefix: 'daily-loop' });
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(asOf) });
  const project = await createResearchProject({ directory: projectDir, config });
  if (postgres) assert.equal(project.persistence, 'postgres@1');
  t.mock.method(globalThis, 'fetch', () => assert.fail('no external transport'));
  const network = mockWebNetwork(t, {
    passthroughLoopback: true,
    routes: {
      [robots]: { body: 'User-agent: *\nAllow: /\n' },
      [url]: {
        body: html,
        headers: { 'content-type': 'text/html; charset=utf-8' }
      }
    }
  });
  let calls = 0;
  let granted;
  const ref = (runId) => ({ projectDir, runId });
  const submit = (runId, harness, dailyBriefBudget = true) =>
    submitResearchTask({
      ...ref(runId),
      question,
      harness,
      dailyBriefBudget,
      sourceManifestSha256: null,
      authorization: { providerApproved: true, dataApproved: true, costApproved: true }
    });
  const work = (runId, mode = 'normal', controls = {}) =>
    workResearchTask({
      ...ref(runId),
      ...controls,
      apiKey: 'synthetic-placeholder',
      async fetchImpl(request, options) {
        calls++;
        assert.equal(String(request), endpoint);
        const { messages, tools } = JSON.parse(options.body);
        assert.ok(messages.some((m) => m.content?.includes(question)));
        if (mode === 'unknown') throw Error('synthetic transport lost');
        const result = messages.find((m) => m.role === 'tool');
        if (!result) {
          granted ??= tools;
          assert.deepEqual(tools, granted);
          assert.ok(tools.some((t) => t.function.name === 'public_web_read'));
          return response(
            { tool_calls: mode === 'bundle' ? [read('one'), read('two')] : [read('one')] },
            'tool_calls'
          );
        }
        const { value } = JSON.parse(result.content);
        assert.match(value.text, /12 units/);
        assert.equal(value.retrievedAt, asOf);
        return response({ content: '12 units. [[WEB:' + value.manifestSha256 + ':1]]' }, 'stop');
      }
    });
  const inspect = async (runId) => {
    const task = ref(runId);
    const { run, definition } = await inspectResearchTask(task);
    assert.equal(run.definition.grantId, definition.grantId);
    const { publication } = await readResearchPublication(task);
    const { requests } = await inspectResearchCapacity(task);
    let evidence;
    if (publication) {
      const [, manifestSha256] = publication.content.text.match(/\[\[WEB:([a-f0-9]{64}):1\]\]/);
      const source = await loadProjectSources({ projectDir, manifestSha256 });
      [evidence] = source.catalog.documents;
      assert.equal(evidence.web.finalUrl, url);
      assert.equal(evidence.web.retrievedAt, asOf);
      assert.equal(Buffer.from(evidence.originalBase64, 'base64').toString(), html);
    }
    return { run, definition, publication, requests, evidence };
  };
  await assert.rejects(submit('invalid', serial, false), /PROJECT_HARNESS_UNSUPPORTED/);
  await submit('first');
  await assert.rejects(submit('first', serial), /PROJECT_TASK_ALREADY_DEFINED/);
  await work('first');
  const first = await inspect('first');
  await submit('second', serial);
  const stop = new AbortController();
  const paused = await work('second', 'normal', {
    hostSignal: stop.signal,
    onCheckpoint({ phase }) {
      if (phase === 'result-committed') stop.abort();
    }
  });
  assert.equal(paused.workerStatus, 'interrupted');
  assert.equal(calls, 3);
  assert.equal(network.calls.length, 4);
  // Roll back for new work while B still owns an unconsumed, committed tool result.
  await submit('rollback');
  await submit('second');
  await work('second');
  const second = await inspect('second');
  await work('rollback');
  const rollback = await inspect('rollback');
  for (const [saved, expected] of [
    [first, undefined],
    [second, serial],
    [rollback, undefined]
  ]) {
    const { run, definition, publication, requests } = saved;
    assert.equal(definition.harness, expected);
    assert.equal(
      run.definition.bindings.adapters.find((a) => a.id === 'execution-loop')?.version,
      expected
    );
    assert.equal(run.status, 'completed', run.snapshot.code);
    assert.deepEqual(run.definition.config, first.run.definition.config);
    assert.deepEqual(run.definition.rootLimits, first.run.definition.rootLimits);
    assert.equal(run.definition.question, first.run.definition.question);
    assert.deepEqual(definition.authorization, first.definition.authorization);
    assert.deepEqual(run.rootUsage, { model: 2, tool: 1 });
    assert.deepEqual(
      requests.map((r) => r.state),
      ['completed', 'completed']
    );
    assert.equal(publication.receipt.runId, run.runId);
    assert.equal(publication.receipt.revision, 1);
    assert.match(publication.content.text, /12 units\. \[\[WEB:[a-f0-9]{64}:1\]\]/);
  }
  assert.equal(new Set([first, second, rollback].map((v) => v.run.runId)).size, 3);
  assert.equal(calls, 6);
  assert.deepEqual(
    network.calls.map((c) => c.url),
    [robots, url, robots, url, robots, url]
  );
  for (const item of [first, second]) {
    await work(item.run.runId);
    assert.deepEqual(await inspect(item.run.runId), item);
  }
  assert.equal(calls, 6);
  assert.equal(network.calls.length, 6);

  // Distinguish the loops behaviorally: B rejects a batch before the first read.
  await submit('bundle', serial);
  await work('bundle', 'bundle');
  const batch = await inspect('bundle');
  assert.equal(batch.run.snapshot.code, 'SINGLE_CALL_REQUIRED');
  assert.deepEqual(batch.run.rootUsage, { model: 1, tool: 0 });
  assert.equal(batch.publication, null);
  await submit('stopped', serial);
  await work('stopped', 'normal', {
    async onCheckpoint({ phase }) {
      if (phase === 'proposal-sealed') await cancelResearchTask(ref('stopped'));
    }
  });
  assert.equal((await inspect('stopped')).run.status, 'cancelled');
  assert.equal(calls, 8);
  await submit('lost', serial);
  await work('lost', 'unknown');
  const lost = await inspect('lost');
  assert.equal(lost.run.status, 'failed');
  assert.equal(lost.run.snapshot.gatewayOutcome, 'unknown');
  assert.equal(lost.requests.length, 1);
  assert.equal(lost.publication, null);
  await work('lost');
  assert.deepEqual(await inspect('lost'), lost);
  assert.equal(calls, 9);
  assert.equal(network.calls.length, 6);
});

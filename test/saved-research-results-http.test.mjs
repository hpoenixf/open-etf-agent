import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import test from 'node:test';
import {
  createConversation,
  readConversationInput,
  readConversationMessage,
  submitConversationMessage,
  cancelConversationMessage
} from '../src/conversation.mjs';
import { createLocalGuiWorkspace, startLocalGui } from '../src/gui-server.mjs';
import { GO_DEEPSEEK_MODEL } from '../src/gateway.mjs';
import {
  inspectResearchProject,
  inspectResearchTask,
  readResearchOutput
} from '../src/research-project.mjs';
import { listResearchResults } from '../src/research-suite/workbench.mts';
import { createSavedResultsReader } from '../src/research-suite/saved-results-http.mts';
import { mockWebNetwork } from './fixtures/web-network.mjs';

const collection = '/api/research-results';
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const cookie = { cookie: 'owner=fixture-a' };
async function fixture(t) {
  await mkdir('test-output', { recursive: true });
  const projectDir = await mkdtemp(resolve('test-output/saved-results-'));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  return projectDir;
}
async function post(origin, path, body) {
  const reply = await fetch(origin + path, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
  assert.ok(reply.ok, await reply.clone().text());
  return reply.json();
}
async function awaitCompleted(origin, path) {
  for (let i = 0; i < 100; i++) {
    const [message] = (await fetch(origin + path).then((r) => r.json())).messages;
    if (message?.status === 'completed') return message;
    if (['failed', 'cancelled'].includes(message?.status)) assert.fail(JSON.stringify(message));
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.fail('Original result did not settle');
}
async function mounted(t, projectDir, options = {}, counters = { calls: 0 }) {
  const { projectId } = await inspectResearchProject({ projectDir });
  const workspaceId = 'fixture-workspace';
  const authorize = (value) => {
    if (value === cookie.cookie) return { role: 'owner', ownerId: 'fixture-a', workspaceId };
    // Shared fixture Project for the cursor-only check; it does not weaken the
    // unauthenticated/foreign-Workspace checks applied to the original URLs.
    if (value === 'owner=fixture-b') return { role: 'owner', ownerId: 'fixture-b', workspaceId };
    if (value === 'guest=fixture') return { role: 'guest', ownerId: 'guest', workspaceId };
    return null;
  };
  let handle, workspace;
  const server = createServer((req, res) => {
    void (async () => {
      const response = await handle(
        new Request(origin + req.url, { method: req.method, headers: req.headers })
      );
      if (response) {
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(await response.text());
      } else if (authorize(req.headers.cookie)?.role === 'owner') {
        await workspace.handle(req, res);
      } else {
        res.writeHead(404).end();
      }
    })().catch(() => res.writeHead(500).end());
  });
  const ready = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await ready;
  const origin = 'http://127.0.0.1:' + server.address().port;
  const close = async () => {
    await workspace?.close();
    if (server.listening) await new Promise((r) => server.close(r));
  };
  t.after(close);
  workspace = await createLocalGuiWorkspace({
    ...options,
    origin,
    projectDir,
    processRole: 'web',
    fetchImpl() {
      counters.calls++;
      throw Error('Read path must not dispatch');
    },
    onDailyCompleted() {
      counters.calls++;
      throw Error('Read path must not deliver');
    }
  });
  handle = createSavedResultsReader({
    trustedOrigin: origin,
    projectDir,
    projectId,
    resolveSession(req, requestedProjectId) {
      return requestedProjectId === projectId ? authorize(req.headers.get('cookie')) : null;
    }
  });
  return {
    close,
    origin,
    get: (url, headers = cookie) => fetch(origin + url, { headers })
  };
}

test('authorized Workbench reader resumes saved reports, rejects a foreign cursor/id and leaves missing artifacts unavailable', async (t) => {
  const projectDir = await fixture(t);
  const writer = await startLocalGui({ projectDir });
  t.after(() => writer.close());
  // Exposing a localhost Workspace does not automatically mount this reader.
  assert.equal((await fetch(writer.origin + collection)).status, 404);
  const workspace = await fetch(writer.origin + '/api/workspace').then((r) => r.json());
  const originalRows = [];
  for (const question of ['Alpha saved report', 'Beta saved report']) {
    const { id: conversationId } = await post(writer.origin, '/api/conversations', {});
    const path = '/api/conversations/' + conversationId;
    const messageId = 'original';
    const accepted = await post(writer.origin, path + '/messages', {
      messageId,
      question,
      sourceId: workspace.sources[0].id
    });
    const done = await awaitCompleted(writer.origin, path);
    assert.equal(accepted.runId, done.runId);
    const ref = { projectDir, conversationId, messageId };
    const { output } = await readConversationMessage(ref);
    assert.equal(output.kind, 'report');
    assert.equal(output.publicationStatus, 'published');
    originalRows.push({
      ref,
      runId: done.runId,
      report: output.report,
      revision: output.revision,
      directory: output.directory
    });
  }
  const skipped = 'cancelled-fixture';
  const { sourceManifestSha256 } = await readConversationInput(originalRows[0].ref);
  const rejected = { projectDir, conversationId: skipped, messageId: 'original' };
  await createConversation(rejected);
  await submitConversationMessage({
    ...rejected,
    sourceManifestSha256,
    text: 'Cancelled not a report'
  });
  await cancelConversationMessage(rejected);
  const ids = await readdir(join(projectDir, 'tasks'));
  await writer.close();

  const a = await mounted(t, projectDir);
  for (const unauthenticated of [{}, { cookie: 'guest=fixture' }, { cookie: 'owner=foreign' }])
    assert.equal((await a.get(collection, unauthenticated)).status, 404);
  assert.equal(
    (await a.get(collection, { ...cookie, 'sec-fetch-site': 'cross-site' })).status,
    404
  );
  assert.equal((await a.get(collection + '?projectDir=/untrusted')).status, 400);
  assert.equal((await a.get(collection + '?query=x&query=y')).status, 400);
  const response = await a.get(collection + '?limit=1');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const first = await response.json();
  assert.equal(first.schemaVersion, 'saved-research-results@1');
  assert.equal(first.total, 2);
  assert.equal(first.items.length, 1);
  assert.ok(first.nextCursor);
  const path = collection + '?limit=1&cursor=' + first.nextCursor;
  assert.equal((await a.get(path, { cookie: 'owner=fixture-b' })).status, 404);
  assert.equal((await a.get(first.items[0].originalHref, { cookie: 'owner=foreign' })).status, 404);
  const generic = await listResearchResults({ projectDir, limit: 1 });
  assert.equal((await a.get(collection + '?cursor=' + generic.nextCursor)).status, 404);
  assert.doesNotMatch(JSON.stringify(first), /excerpt|private-source|projectDir|sourceId/);
  await a.close();

  const cold = await mounted(t, projectDir);
  const next = await cold.get(path).then((r) => r.json());
  assert.equal(next.items.length, 1);
  assert.equal(next.nextCursor, null);
  assert.deepEqual(
    new Set([...first.items, ...next.items].map((r) => r.runId)),
    new Set(originalRows.map((r) => r.runId))
  );
  for (const row of [...first.items, ...next.items]) {
    const saved = originalRows.find((r) => r.runId === row.runId);
    assert.equal(row.kind, 'report');
    assert.equal(row.artifactRevision, saved.revision.revisionId);
    assert.equal(row.openHref, '/#' + saved.ref.conversationId + '~original');
    const original = await cold.get(row.originalHref);
    assert.equal(original.status, 200);
    assert.equal(sha(Buffer.from(await original.arrayBuffer())), row.sha256);
  }
  const filtered = await cold.get(collection + '?query=Alpha').then((r) => r.json());
  assert.deepEqual(
    filtered.items.map((r) => r.runId),
    [originalRows[0].runId]
  );

  const target = originalRows.find((r) => r.runId === next.items[0].runId);
  const originalPath = join(target.directory, 'artifacts', 'objects', target.report.sha256 + '.md');
  await rename(originalPath, originalPath + '.fixture-held');
  const unavailable = await cold.get(path).then((r) => r.json());
  assert.equal(unavailable.items[0].runId, target.runId);
  assert.equal(unavailable.items[0].kind, 'unavailable');
  assert.equal(unavailable.items[0].originalHref, undefined);
  assert.equal((await cold.get(next.items[0].originalHref)).status, 404);
  assert.deepEqual(await readdir(join(projectDir, 'tasks')), ids);
});

test('a completed Daily Brief reopens the exact published answer, without creating a report, run or mail', async (t) => {
  const projectDir = await fixture(t);
  const liveConfig = {
    gateway: {
      provider: 'opencode-go-owner',
      endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
      model: GO_DEEPSEEK_MODEL,
      apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
    },
    limits: { model: 12 }
  };
  const env = { ETF_GUI_PROVIDER_KEY: 'synthetic-test-only', ETF_GUI_DAILY_AUTORUN: '1' };
  const url = 'https://verified.example/notice';
  const mock = mockWebNetwork(t, {
    passthroughLoopback: true,
    routes: {
      'https://verified.example/robots.txt': { status: 404 },
      [url]: { body: 'Original fixture notice about a current-day release.' }
    }
  });
  const counters = { calls: 0 };
  const proposal = (message, finish_reason) =>
    Response.json({
      choices: [{ index: 0, message: { role: 'assistant', ...message }, finish_reason }],
      usage: { prompt_tokens: 2, completion_tokens: 2, total_tokens: 4 }
    });
  let now = Date.parse('2031-01-02T00:59:00Z'),
    failNextDay = false;
  const writer = await startLocalGui({
    projectDir,
    liveConfig: { ...liveConfig, connectivity: { web: true } },
    env,
    dailyClock: () => now,
    fetchImpl(_endpoint, options) {
      counters.calls++;
      if (failNextDay) return proposal({ content: null }, 'content_filter');
      if (counters.calls === 1)
        return proposal(
          {
            content: null,
            tool_calls: [
              {
                id: 'original-source',
                type: 'function',
                function: { name: 'public_web_read', arguments: JSON.stringify({ url }) }
              }
            ]
          },
          'tool_calls'
        );
      const messages = JSON.parse(options.body).messages;
      const { value } = JSON.parse(
        messages.find((m) => m.tool_call_id === 'original-source').content
      );
      assert.match(value.text, /Original fixture notice/);
      return proposal(
        { content: '已发布的合成早报。 [[WEB:' + value.manifestSha256 + ':1]]' },
        'stop'
      );
    },
    onDailyCompleted() {
      assert.fail('The fixture has no mail consent');
    }
  });
  t.after(() => writer.close());
  await post(writer.origin, '/api/daily-watch', {
    question: '【早报】合成样例',
    localTime: '09:00',
    enabled: true
  });
  now += 60_000;
  await writer.sweepDaily();
  if (counters.calls !== 2) {
    const [w] = (await fetch(writer.origin + '/api/daily-watch').then((r) => r.json())).items;
    const id = w.history[0]?.runId;
    const inspected = id ? await inspectResearchTask({ projectDir, runId: id }) : null;
    assert.equal(
      counters.calls,
      2,
      JSON.stringify({
        status: inspected?.run?.status,
        code: inspected?.run?.snapshot?.code,
        net: mock.calls.map(({ url }) => url)
      })
    );
  }
  failNextDay = true;
  now = Date.parse('2031-01-03T01:00:00Z');
  await writer.sweepDaily();
  const [watch] = (await fetch(writer.origin + '/api/daily-watch').then((r) => r.json())).items;
  const [failed, original] = watch.history;
  assert.equal(failed.status, 'failed');
  assert.equal(original.status, 'completed');
  const path = '/api/conversations/' + original.conversationId + '/messages/' + original.messageId;
  const { body: originalBody } = await fetch(writer.origin + path + '/body').then((r) => r.json());
  const originalSources = await fetch(writer.origin + path + '/sources').then((r) => r.json());
  assert.equal(originalSources.availability, 'available');
  assert.deepEqual(
    originalSources.readSources.map(({ url, cited }) => [url, cited]),
    [[url, true]]
  );
  const frozen = [counters.calls, mock.calls.map(({ url }) => url)];
  await writer.close();

  // The read process has different scheduling flags and deliberately unusable
  // dispatch/delivery hooks; neither can be needed for readback.
  const before = await inspectResearchProject({ projectDir });
  const cold = await mounted(
    t,
    projectDir,
    {
      liveConfig,
      env: { ...env, ETF_GUI_DAILY_AUTORUN: '0' }
    },
    counters
  );
  const after = await inspectResearchProject({ projectDir });
  assert.notEqual(after.configSha256, before.configSha256);
  const list = await cold.get(collection).then((r) => r.json());
  assert.equal(list.total, 1);
  const [row] = list.items;
  assert.equal(row.kind, 'published-answer');
  assert.equal(row.runId, original.runId);
  assert.equal(row.artifactRevision, undefined);
  assert.equal(row.openHref, '/#' + original.conversationId + '~' + original.messageId);
  for (let i = 0; i < 2; i++) {
    const read = await cold.get(row.originalHref);
    assert.equal(read.status, 200);
    const { body } = await read.json();
    assert.deepEqual(body, originalBody);
    assert.deepEqual([body.sha256, body.revision], [row.sha256, row.publicationRevision]);
  }
  const sources = await cold.get(row.sourcesHref);
  assert.equal(sources.status, 200);
  assert.deepEqual(await sources.json(), originalSources);
  assert.equal((await cold.get(row.originalHref.replace('/body', '/report.md'))).status, 404);
  assert.deepEqual([counters.calls, mock.calls.map(({ url }) => url)], frozen);
});

test('committed progress parts without final publication are not listed as saved results', async (t) => {
  const parent = await fixture(t);
  const projectDir = join(parent, 'recoverable');
  const runFixture = (...options) =>
    execFileSync(
      process.execPath,
      ['src/research-recovery-cli.mjs', ...options, '--project', projectDir],
      { encoding: 'utf8', timeout: 10000 }
    );
  const { runId } = JSON.parse(runFixture('demo', 'init'));
  runFixture('demo', 'work', '--stop-after-part', '1');
  const source = await readResearchOutput({ projectDir, runId });
  assert.equal(source.kind, 'partial-answer');
  assert.equal(source.publicationStatus, 'parts-published');
  assert.equal(source.delivery.parts.length, 1);

  const { projectId } = await inspectResearchProject({ projectDir });
  const trustedOrigin = 'http://127.0.0.1:9119';
  const read = createSavedResultsReader({
    trustedOrigin,
    projectId,
    projectDir,
    resolveSession: () => ({ role: 'owner', ownerId: 'fixture-a', workspaceId: 'test' })
  });
  const result = await read(new Request(trustedOrigin + collection));
  assert.equal(result.status, 200);
  assert.equal((await result.json()).total, 0);
});

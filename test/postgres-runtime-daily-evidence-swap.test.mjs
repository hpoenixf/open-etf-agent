import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { inspectConversationMessage } from '../src/conversation/service.mts';
import { loadProjectSources } from '../src/research-project/sources.mts';
import { inspectResearchTask, readResearchPublication } from '../src/research-project/project.mts';
import { acquireProjectWebSources } from '../src/web/acquisition.mts';
import { dailyHttpCase, dailyHttpWorkspace } from './fixtures/daily-http-workspace.mjs';
import { mockWebNetwork } from './fixtures/web-network.mjs';

const question = '早报：核实合成披露的金额并引用原文，只依据本次取得的公开证据。';
const officialUrl = 'https://example.com/issuer-disclosure';
const robots = 'https://example.com/robots.txt';
const before = Date.parse('2026-12-14T08:55:00+08:00');
const due = Date.parse('2026-12-14T09:00:00+08:00');
const watchId = 'w' + '1'.repeat(24);
const gatewayEndpoint = 'https://opencode.ai/inference/go/openai/v1/chat/completions';
const syntheticVersions = Object.freeze({
  a: '<!doctype html><h1>合成发行人披露</h1><p>经确认金额为 12 个合成单位。</p>',
  b: '<!doctype html><h1>合成发行人披露修订</h1><p>经确认金额为 19 个合成单位。</p>'
});
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const answer = (message, finish_reason) =>
  Response.json({ choices: [{ message: { role: 'assistant', ...message }, finish_reason }] });
const call = (name, args) =>
  answer(
    {
      tool_calls: [
        { id: name, type: 'function', function: { name, arguments: JSON.stringify(args) } }
      ]
    },
    'tool_calls'
  );

async function inspect(workspace, host) {
  const schedule = await host.daily();
  const [watch] = schedule.items;
  assert.equal(watch.id, watchId);
  assert.equal(watch.history.length, 1);
  const [row] = watch.history;
  assert.equal(row.status, 'completed');
  assert.equal(row.date, '2026-12-14');
  assert.equal(row.scheduledAt, new Date(due).toISOString());
  const { projectDir } = workspace;
  const { conversationId, messageId } = row;
  const { runId } = await inspectConversationMessage({ projectDir, conversationId, messageId });
  const path = '/api/conversations/' + conversationId + '/messages/' + messageId;
  const json = async (suffix) => {
    const response = await host.get(path + suffix);
    assert.equal(response.status, 200, suffix);
    return response.json();
  };
  const [body, sources, task, publication, acquisitions] = await Promise.all([
    json('/body'),
    json('/sources'),
    inspectResearchTask({ projectDir, runId }),
    readResearchPublication({ projectDir, runId }),
    readdir(join(projectDir, 'web-acquisitions'))
  ]);
  assert.equal(body.status, 'completed');
  assert.equal(body.body.sha256, digest(body.body.text));
  assert.equal(body.body.revision, 1);
  assert.equal(publication.publication.content.text, body.body.text);
  assert.equal(publication.publication.receipt.runId, runId);
  assert.equal(sources.availability, 'available');
  assert.equal(sources.readSources.length, 1);
  const [excerpt] = sources.readSources;
  assert.deepEqual(
    [excerpt.kind, excerpt.url, excerpt.retrievedAt, excerpt.page, excerpt.pages, excerpt.cited],
    ['web-original-excerpt', officialUrl, new Date(due).toISOString(), 1, 1, true]
  );
  // This is the deterministic extracted HTML text page, not a PDF sheet.
  assert.equal(digest(excerpt.text), excerpt.sha256);
  const reference = excerpt.citationRef.match(/^WEB:([a-f0-9]{64}):1$/);
  assert.ok(reference);
  assert.ok(body.body.text.includes('[[' + excerpt.citationRef + ']]'));
  const manifestSha256 = reference[1];
  const source = await loadProjectSources({ projectDir, manifestSha256 });
  const [document] = source.catalog.documents;
  assert.equal(source.catalog.documents.length, 1);
  assert.equal(document.web.requestedUrl, officialUrl);
  assert.equal(document.web.finalUrl, officialUrl);
  assert.equal(document.web.retrievedAt, excerpt.retrievedAt);
  assert.deepEqual(document.pages, [excerpt.text]);
  assert.deepEqual(document.web.pageMap, [
    { page: 1, sha256: excerpt.sha256, bytes: Buffer.byteLength(excerpt.text) }
  ]);
  assert.equal(digest(Buffer.from(document.originalBase64, 'base64')), document.web.originalSha256);
  assert.equal(acquisitions.length, 1);
  assert.equal(row.emailStatus, 'off');
  return {
    runId,
    row,
    body,
    sources,
    publication,
    source,
    manifestSha256,
    acquisitions,
    frozen: {
      config: task.definition.config,
      authorization: task.definition.authorization,
      taskTime: task.definition.taskTime,
      dailyResearch: task.definition.dailyResearch,
      dailyBrief: task.definition.dailyBrief,
      dailyBriefBudget: task.definition.dailyBriefBudget,
      ownerEvidenceReadRevision: task.definition.ownerEvidenceReadRevision,
      sourceManifestSha256: task.definition.sourceManifestSha256
    },
    usage: task.run.rootUsage
  };
}

dailyHttpCase(
  'swapping only the Daily Watch evidence-source transport preserves original reports and versioned HTML readbacks',
  async (t, postgres) => {
    t.mock.timers.enable({ apis: ['Date'], now: before });
    let binding = null;
    const counts = { provider: 0, search: 0, a: 0, b: 0, email: 0 };
    const network = mockWebNetwork(t, {
      passthroughLoopback: true,
      routes: {
        [robots]: { body: 'User-agent: *\nAllow: /\n' },
        [officialUrl]: () => {
          assert.ok(binding, 'cold read attempted to fetch the official fixture');
          return {
            status: 200,
            headers: { 'content-type': 'text/html; charset=utf-8' },
            body: syntheticVersions[binding]
          };
        }
      }
    });
    const searchFetch = async (endpoint, options) => {
      counts.search++;
      assert.equal(endpoint, 'https://mcp.exa.ai/mcp');
      assert.equal(options.headers.authorization, undefined);
      const { id, params } = JSON.parse(options.body);
      assert.equal(params.name, 'web_search_exa');
      return Response.json({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: officialUrl }] }
      });
    };
    // Swap only the trusted evidence port. Each variant still uses the real
    // URL policy, robots checks, web extractor, acquisition ledger and CAS.
    const evidence = (name) => ({
      searchFetch,
      async acquire(input) {
        assert.equal(binding, null);
        assert.deepEqual(input.urls, [officialUrl]);
        assert.equal(input.approvePublicFetch, true);
        counts[name]++;
        binding = name;
        try {
          return await acquireProjectWebSources(input);
        } finally {
          binding = null;
        }
      }
    });
    const originalSource = evidence('a');
    const replacementSource = evidence('b');
    const app = {
      dailyClock: Date.now,
      liveConfig: {
        gateway: {
          provider: 'opencode-go-owner',
          endpoint: gatewayEndpoint,
          model: 'synthetic-evidence-swap',
          apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
        },
        connectivity: { web: true, search: 'exa-public-preview' },
        limits: { model: 4 }
      },
      env: {
        ETF_GUI_PROVIDER_KEY: 'only-a-test-placeholder',
        ETF_GUI_DAILY_AUTORUN: '1',
        ETF_GUI_DAILY_WATCH_SKILL: 'daily-watch-brief'
      },
      onDailyCompleted() {
        counts.email++;
        assert.fail('fixture must never send email');
      },
      async fetchImpl(endpoint, options) {
        counts.provider++;
        assert.equal(String(endpoint), gatewayEndpoint);
        const { model, messages, tools } = JSON.parse(options.body);
        assert.equal(model, 'synthetic-evidence-swap');
        assert.ok(
          messages.some((m) => typeof m.content === 'string' && m.content.includes(question))
        );
        const results = messages.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content));
        if (!results.length) {
          assert.ok(tools.some((entry) => entry.function.name === 'public_web_search'));
          return call('public_web_search', { query: '合成发行人本次原始披露' });
        }
        assert.match(JSON.stringify(results[0].value), /example\.com\/issuer-disclosure/);
        if (results.length === 1) {
          assert.ok(tools.some((entry) => entry.function.name === 'public_web_read'));
          return call('public_web_read', { url: officialUrl });
        }
        assert.equal(results.length, 2);
        const { value } = results[1];
        assert.equal(value.page, 1);
        assert.equal(value.retrievedAt, new Date(due).toISOString());
        const match = value.text.match(/经确认金额为 (12|19) 个合成单位。/);
        assert.ok(match);
        return answer(
          {
            content:
              '核实的金额：' + match[1] + ' 个合成单位。[[WEB:' + value.manifestSha256 + ':1]]'
          },
          'stop'
        );
      }
    };
    const launch = (workspace, transport) =>
      workspace.launch({
        ...app,
        ownerWebTransport: transport
      });
    const open = (prefix) =>
      dailyHttpWorkspace(t, { liveConfig: app.liveConfig, env: app.env, postgres, prefix });
    const run = async (workspace, evidencePort) => {
      // Distinct disposable Projects permit one new Run for the same frozen
      // schedule. Re-running the original occurrence would be a regression.
      t.mock.timers.setTime(before);
      const host = await launch(workspace, evidencePort);
      const saved = await host.post('/api/daily-watch', {
        requestId: watchId,
        question,
        localTime: '09:00',
        enabled: true,
        emailEnabled: false
      });
      assert.equal(saved.status, 201);
      t.mock.timers.setTime(due);
      await host.sweepDaily();
      const state = await inspect(workspace, host);
      await host.close();
      return state;
    };

    const first = await open('daily-evidence-original');
    const replacement = await open('daily-evidence-replacement');
    const original = await run(first, originalSource);
    const changed = await run(replacement, replacementSource);
    assert.deepEqual(changed.frozen, original.frozen);
    assert.equal(original.frozen.sourceManifestSha256, null);
    assert.equal(original.frozen.dailyBriefBudget, 'daily-brief-budget@1');
    assert.deepEqual(original.frozen.authorization, {
      providerApproved: true,
      dataApproved: true,
      costApproved: true
    });
    assert.deepEqual(changed.usage, original.usage);
    assert.deepEqual(original.usage, { model: 3, tool: 2 });
    assert.notEqual(changed.runId, original.runId);
    assert.notEqual(changed.manifestSha256, original.manifestSha256);
    assert.notEqual(changed.sources.readSources[0].id, original.sources.readSources[0].id);
    for (const [read, name, units] of [
      [original, 'a', 12],
      [changed, 'b', 19]
    ]) {
      assert.equal(
        Buffer.from(read.source.catalog.documents[0].originalBase64, 'base64').toString(),
        syntheticVersions[name]
      );
      assert.ok(read.body.body.text.includes('核实的金额：' + units));
    }
    assert.notEqual(changed.body.body.sha256, original.body.body.sha256);
    assert.deepEqual(counts, { provider: 6, search: 2, a: 1, b: 1, email: 0 });
    assert.deepEqual(
      network.calls.map(({ url }) => url),
      [robots, officialUrl, robots, officialUrl]
    );
    const lookups = [...network.lookups];

    for (const evidencePort of [replacementSource, originalSource]) {
      const host = await launch(first, evidencePort);
      await host.sweepDaily();
      assert.deepEqual(await inspect(first, host), original);
      await host.close();
    }
    const coldReplacement = await launch(replacement, originalSource);
    await coldReplacement.sweepDaily();
    assert.deepEqual(await inspect(replacement, coldReplacement), changed);
    await coldReplacement.close();
    assert.deepEqual(counts, { provider: 6, search: 2, a: 1, b: 1, email: 0 });
    assert.deepEqual(
      network.calls.map(({ url }) => url),
      [robots, officialUrl, robots, officialUrl]
    );
    assert.deepEqual(network.lookups, lookups);
  }
);

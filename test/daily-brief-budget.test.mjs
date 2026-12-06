import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { startLocalGui } from '../src/gui-server.mjs';
import { dailyBriefTurn, dailySearchCount } from '../src/research-control-policy.mjs';

test('brief guidance starts at 15, ends search at 25 and protects the last model slots', () => {
  const turn = (searches, remainingTools = 45, slots = 12) =>
    dailyBriefTurn({ searches, remainingTools, slots });
  assert.equal(turn(14), null);
  assert.equal(turn(15), 'recommend-close');
  assert.equal(turn(24), 'recommend-close');
  assert.equal(turn(25), 'close-search');
  assert.equal(turn(11, 0), 'deliver');
  assert.equal(turn(0, 59, 2), 'deliver');
  const calls = ['public_web_search_yuanbao_mcp', 'public_web_search', 'public_web_read'].map(
    (name, i) => ({ name, id: 'x' + i })
  );
  assert.equal(
    dailySearchCount([
      { role: 'assistant', calls },
      ...calls.map(({ id }, i) => ({
        role: 'tool',
        callId: id,
        result: { callId: id, dispatched: i !== 1, status: 'succeeded' }
      }))
    ]),
    1
  );
});

test('real Daily Watch path preserves final body after 25 search and 60 tool calls', async (t) => {
  await mkdir('test-output', { recursive: true });
  const projectDir = await mkdtemp(resolve('test-output/daily-budget-'));
  const instances = [];
  t.after(async () => {
    for (const instance of instances) await instance.close();
    await rm(projectDir, { recursive: true, force: true });
  });
  let now = Date.parse('2026-11-24T08:55:00+08:00'),
    searchCalls = 0,
    readCalls = 0,
    modelCalls = 0,
    proposed = 0;
  let sawSoft = false,
    sawSearchClosed = false,
    sawToolFree = false;
  const answers = '已核实的公开消息；其余不作判断。';
  const url = 'https://example.com/source',
    saved = new Map();
  const model = (message, reason) =>
    Response.json({
      choices: [{ message: { role: 'assistant', ...message }, finish_reason: reason }]
    });
  const call = (name, args) => ({
    type: 'function',
    id: 'b' + ++proposed,
    function: { name, arguments: JSON.stringify(args) }
  });
  const app = {
    projectDir,
    dailyClock: () => now,
    liveConfig: {
      gateway: {
        provider: 'opencode-go-owner',
        endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
        model: 'synthetic-model',
        apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
      },
      connectivity: { web: true, search: 'exa-public-preview' },
      limits: { maxRounds: 20, model: 20, maxTools: 32, tool: 40 }
    },
    env: { ETF_GUI_PROVIDER_KEY: 'fixture-placeholder', ETF_GUI_DAILY_AUTORUN: '1' },
    ownerWebTransport: {
      async searchFetch(_url, options) {
        searchCalls++;
        const { id } = JSON.parse(options.body);
        return Response.json({
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: url }] }
        });
      },
      async acquire({ acquisitionId }) {
        readCalls++;
        const manifestSha256 = 'a'.repeat(64);
        const safeSource = {
          manifestSha256,
          catalog: {
            documents: [
              {
                pages: ['Evidence'],
                web: {
                  requestedUrl: url,
                  finalUrl: url,
                  retrievedAt: '2026-11-24T00:00:00.000Z',
                  originalSha256: 'd'.repeat(64)
                }
              }
            ]
          }
        };
        saved.set(acquisitionId, safeSource);
        return safeSource;
      },
      async inspect({ acquisitionId }) {
        const row = saved.get(acquisitionId);
        assert.ok(row);
        return { status: 'succeeded', manifestSha256: row.manifestSha256, plan: { urls: [url] } };
      },
      async load() {
        return saved.values().next().value;
      }
    },
    async fetchImpl(_url, options) {
      modelCalls++;
      const body = JSON.parse(options.body);
      const names = (body.tools ?? []).map((t) => t.function.name);
      if (
        searchCalls >= 15 &&
        searchCalls < 25 &&
        JSON.stringify(body.messages).includes('15 searches have been used')
      )
        sawSoft = true;
      if (searchCalls < 25) {
        assert.ok(names.includes('public_web_search'));
        return model(
          {
            tool_calls: Array.from({ length: searchCalls === 20 ? 6 : 5 }, () =>
              call('public_web_search', { query: 'synthetic fixture ' + proposed })
            )
          },
          'tool_calls'
        );
      }
      assert.ok(!names.includes('public_web_search'));
      sawSearchClosed = true;
      if (readCalls < 35) {
        assert.ok(names.includes('public_web_read'));
        const batch = readCalls === 30 ? 6 : 5; // Limit must stop the last call inside an already sealed group.
        return model(
          { tool_calls: Array.from({ length: batch }, () => call('public_web_read', { url })) },
          'tool_calls'
        );
      }
      assert.equal(names.length, 0);
      sawToolFree = true;
      return model({ content: answers }, 'stop');
    }
  };
  const gui = await startLocalGui(app);
  instances.push(gui);
  const posted = await fetch(gui.origin + '/api/daily-watch', {
    method: 'POST',
    headers: { origin: gui.origin, 'content-type': 'application/json' },
    body: JSON.stringify({
      question: '早报：请给今天的公开新闻摘要',
      localTime: '09:00',
      enabled: true
    })
  });
  assert.equal(posted.status, 201);
  now = Date.parse('2026-11-24T09:00:00+08:00');
  await gui.sweepDaily();
  const daily = await fetch(gui.origin + '/api/daily-watch').then((r) => r.json());
  const [row] = daily.items[0].history;
  assert.equal(
    row.status,
    'completed',
    JSON.stringify({
      row,
      modelCalls,
      searchCalls,
      readCalls,
      sawSoft,
      sawSearchClosed,
      sawToolFree
    })
  );
  assert.deepEqual([searchCalls, readCalls, modelCalls], [25, 35, 13]);
  assert.ok(sawSoft && sawSearchClosed && sawToolFree);
  await gui.close();
  const cold = await startLocalGui(app);
  instances.push(cold);
  await cold.sweepDaily();
  const result = await fetch(
    cold.origin +
      '/api/conversations/' +
      row.conversationId +
      '/messages/' +
      row.messageId +
      '/body'
  );
  assert.equal(result.status, 200);
  assert.equal((await result.json()).body.text, answers);
  assert.deepEqual([searchCalls, readCalls, modelCalls], [25, 35, 13]);
});

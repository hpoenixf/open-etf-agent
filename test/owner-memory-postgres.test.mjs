import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';
import { createOwnerMemoryStore } from '../src/owner-memory/pg.mts';

const url = process.env.OPEN_ETF_OWNER_MEMORY_TEST_PG_URL;
test(
  'pgvector: scoped CRUD, revisions, conflicts and disabled recall',
  { skip: !url },
  async (t) => {
    const address = new URL(url);
    assert.equal(address.hostname, '127.0.0.1');
    assert.match(address.pathname, /^\/owner_memory_[0-9a-f]{12}$/);
    const pool = new pg.Pool({ connectionString: url, max: 3 });
    t.after(() => pool.end());
    let embeddings = 0;
    const store = createOwnerMemoryStore({
      db: pool,
      dimensions: 3,
      embeddingSpace: 'synthetic-test@1',
      async embed() {
        embeddings++;
        return [1, 2, 3];
      }
    });
    const owner = 'synthetic-owner-a',
      other = 'synthetic-owner-b';
    const initial = await store.create(owner, 'First synthetic record');
    assert.equal(initial.version, 1);
    assert.equal(await store.get(other, initial.id), null);
    assert.deepEqual(await store.recall(other, 'Synthetic lookup'), []);
    assert.equal((await store.recall(owner, 'Synthetic lookup'))[0].id, initial.id);
    const beforeToggle = embeddings;
    const disabled = await store.edit(owner, initial.id, 1, { enabled: false });
    assert.equal(disabled.enabled, false);
    assert.equal(embeddings, beforeToggle);
    assert.equal((await store.list(owner))[0].id, initial.id);
    assert.deepEqual(await store.recall(owner, 'Synthetic lookup'), []);
    assert.deepEqual(await store.revalidate(owner, [initial]), []);
    const parallel = await Promise.all([
      store.edit(owner, initial.id, 2, { body: 'First concurrent replacement' }),
      store.edit(owner, initial.id, 2, { body: 'Second concurrent replacement' })
    ]);
    const applied = parallel.filter(Boolean);
    assert.equal(applied.length, 1);
    assert.equal(applied[0].enabled, false);
    assert.equal(applied[0].version, 3);
    assert.deepEqual(
      (await store.history(owner, initial.id)).map((row) => row.operation),
      ['updated', 'configured', 'created']
    );
    assert.equal(await store.remove(other, initial.id, 3), false);
    assert.equal(await store.remove(owner, initial.id, 3), true);
    assert.deepEqual(await store.list(owner), []);
    assert.equal(await store.get(owner, initial.id), null);
    const residual = await pool.query(
      'SELECT count(*)::int AS total FROM owner_memory_revisions WHERE workspace_id=$1 AND id=$2 AND (body IS NOT NULL OR source IS NOT NULL)',
      [owner, initial.id]
    );
    assert.equal(residual.rows[0].total, 0);
  }
);

test(
  'PG atomic conversation capture keeps one receipt across retries and does not revive edits or deletion',
  { skip: !url },
  async (t) => {
    const address = new URL(url);
    assert.equal(address.hostname, '127.0.0.1');
    assert.match(address.pathname, /^\/owner_memory_[0-9a-f]{12}$/);
    const pool = new pg.Pool({ connectionString: url, max: 3 });
    t.after(() => pool.end());
    let external = 0;
    let local = 0;
    let release;
    const hold = new Promise((r) => {
      release = r;
    });
    const store = createOwnerMemoryStore({
      db: pool,
      dimensions: 3,
      embeddingSpace: 'synthetic-test@1',
      async embed() {
        external++;
        return [1, 2, 3];
      },
      async captureEmbedLocal() {
        local++;
        if (local === 2) release();
        await hold;
        return [1, 2, 3];
      }
    });
    const workspace = 'capture-owner-a';
    const fact = '合成用户的跨周图表偏好';
    const proposal = { ref: 'turn:' + 'a'.repeat(64), category: 'preference' };
    assert.equal(store.conversationCaptureAvailable, true);
    const calls = await Promise.all([
      store.captureConversation(workspace, fact, proposal),
      store.captureConversation(workspace, fact, { ...proposal, ref: 'turn:' + 'b'.repeat(64) })
    ]);
    assert.deepEqual(calls.map((i) => i.status).sort(), ['already-saved', 'saved']);
    assert.equal(calls[0].id, calls[1].id);
    assert.equal(calls[0].sha256, calls[1].sha256);
    assert.equal(calls[0].version, 1);
    assert.equal((await store.history(workspace, calls[0].id)).length, 1);
    assert.equal((await store.source(workspace, calls[0].id)).source.kind, 'conversation');
    assert.equal(await store.get('capture-guest-b', calls[0].id), null);
    assert.equal(external, 0);
    assert.equal(local, 2);
    assert.equal(
      (await store.captureConversation(workspace, fact, proposal)).status,
      'already-saved'
    );
    assert.equal(local, 2);
    assert.equal((await store.configure(workspace, calls[0].id, 1, false)).enabled, false);
    assert.equal((await store.captureConversation(workspace, fact, proposal)).status, 'disabled');
    const newer = await store.edit(workspace, calls[0].id, 2, { body: '合成用户修改后的偏好' });
    assert.equal(newer.version, 3);
    assert.equal((await store.captureConversation(workspace, fact, proposal)).status, 'changed');
    assert.equal((await store.get(workspace, calls[0].id)).body, newer.body);
    assert.equal(await store.remove(workspace, calls[0].id, 3), true);
    assert.equal((await store.captureConversation(workspace, fact, proposal)).status, 'deleted');
    assert.equal(local, 2);
    assert.deepEqual(
      await store.captureConversation(workspace, '合成撤权检验', {
        ...proposal,
        authorizeWrite: async () => false
      }),
      { status: 'not-authorized' }
    );
    assert.equal(await store.lookupConversationCapture(workspace, '合成撤权检验'), null);
    // The intentional manual edit above uses the legacy embed path; chat capture never does.
    assert.equal(external, 1);
    const residual = await pool.query(
      'SELECT count(*)::int AS total FROM owner_memory_revisions WHERE workspace_id=$1 AND id=$2 AND (body IS NOT NULL OR source IS NOT NULL)',
      [workspace, calls[0].id]
    );
    assert.equal(residual.rows[0].total, 0);
  }
);

test(
  'pgvector: managed memory reaches a fresh Owner turn only at dispatch; stale reads, guest and recovery stay isolated',
  { skip: !url },
  async (t) => {
    const { mkdir, mkdtemp, rm } = await import('node:fs/promises');
    const { resolve } = await import('node:path');
    const { setTimeout: wait } = await import('node:timers/promises');
    const { startLocalGui } = await import('../src/gui-host/server.mts');
    const { createOwnerMemoryHandler } = await import('../src/owner-memory/http.mts');
    const { prepareGuiLiveConfig } = await import('../src/gui-host/live-config.mts');
    const { createResearchProject } = await import('../src/research-project/project.mts');
    const { OPENCODE_GO_CURRENT_ENDPOINT, OPENCODE_GO_OWNER_PROVIDER } =
      await import('../src/providers/chat.mts');
    const { OPENAI_RESPONSES_MODEL, OPENAI_RESPONSES_ENDPOINT } =
      await import('../src/providers/openai-responses.mts');
    const address = new URL(url);
    assert.equal(address.hostname, '127.0.0.1');
    assert.match(address.pathname, /^\/owner_memory_[0-9a-f]{12}$/);
    const pool = new pg.Pool({ connectionString: url, max: 3 });
    t.after(() => pool.end());
    await mkdir('test-output', { recursive: true });
    const projectDir = await mkdtemp(resolve('test-output/owner-recall-'));
    t.after(() => rm(projectDir, { recursive: true, force: true }));
    const env = {
      ETF_GUI_PROVIDER_KEY: 'synthetic-no-key',
      ETF_OPENAI_API_KEY: 'synthetic-no-key-direct',
      ETF_GUI_CONCURRENT_ADMISSION: '1'
    };
    const liveConfig = {
      limits: { model: 4 },
      gateway: {
        provider: OPENCODE_GO_OWNER_PROVIDER,
        endpoint: OPENCODE_GO_CURRENT_ENDPOINT,
        model: 'glm-5.3-flash',
        apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
      },
      openAIBackup: { profile: 'owner-gpt-6-1-terra@1', maxOutputTokens: 4096, maxAttempts: 24 }
    };
    const config = prepareGuiLiveConfig(liveConfig, env).config;
    const { projectId: workspaceId } = await createResearchProject({
      directory: projectDir,
      config
    });
    const vector = (text) => (text.includes('irrelevant') ? [0, 1, 0] : [1, 0, 0]);
    let queryCount = 0;
    let beforeRead;
    let unavailable = false;
    let revoked = false;
    const store = createOwnerMemoryStore({
      db: pool,
      dimensions: 3,
      embeddingSpace: 'synthetic-recall@1',
      async embed(text, kind) {
        assert.equal(kind, 'document');
        return vector(text);
      },
      async captureEmbedLocal(text, kind) {
        assert.equal(kind, 'query');
        queryCount++;
        return vector(text);
      }
    });
    const statuses = [];
    const wires = [];
    let gui;
    const cookie = 'fixture=owner';
    async function launch() {
      let handler;
      gui = await startLocalGui({
        projectDir,
        env,
        liveConfig,
        processRole: 'web',
        ownerMemoryManagement: {
          available: (req) => req.headers.cookie === cookie,
          handle: (request) => {
            handler ??= createOwnerMemoryHandler({
              trustedOrigin: gui.origin,
              resolveSession: (req) =>
                req.headers.get('cookie') === cookie ? { role: 'owner', workspaceId } : null,
              store
            });
            return handler(request);
          }
        },
        ownerMemoryRecall: {
          store: {
            recall(...args) {
              if (unavailable) throw Error('synthetic unavailable');
              return store.recall(...args);
            },
            async revalidate(...args) {
              await beforeRead?.();
              return store.revalidate(...args);
            }
          },
          async authorize(req) {
            return {
              role: req.headers.cookie === 'fixture=guest' ? 'guest' : 'owner',
              temporary: req.headers.cookie === 'fixture=temporary',
              workspaceId: req.headers.cookie === 'fixture=foreign' ? 'other-fixture' : workspaceId,
              current: (route) => !revoked && route.endpoint === OPENAI_RESPONSES_ENDPOINT
            };
          },
          observe: (_turn, status) => statuses.push(status)
        },
        async fetchImpl(target, opts) {
          if (opts.method === 'HEAD') return new Response(null, { status: 503 });
          assert.equal(target.href, OPENAI_RESPONSES_ENDPOINT);
          const wire = JSON.parse(opts.body);
          wires.push(wire);
          const found = wire.input.some((m) => m.content?.includes('synthetic blue heading'));
          return Response.json({
            object: 'response',
            model: OPENAI_RESPONSES_MODEL,
            status: 'completed',
            output: [
              {
                type: 'message',
                role: 'assistant',
                status: 'completed',
                content: [{ type: 'output_text', text: found ? 'BLUE' : 'UNKNOWN' }]
              }
            ]
          });
        }
      });
    }
    await launch();
    t.after(() => gui.close());
    const call = (path, body, session = cookie, method = body ? 'POST' : 'GET') =>
      fetch(gui.origin + path, {
        method,
        headers: { origin: gui.origin, cookie: session, 'content-type': 'application/json' },
        ...(body && { body: JSON.stringify(body) })
      });
    const memory = '/api/owner/memories';
    async function add(body, enabled = true) {
      const res = await call(memory, { body, enabled });
      assert.equal(res.status, 201);
      return res.json();
    }
    const messages = '/api/conversations';
    const input = { messageId: 'ask', question: 'Which synthetic heading should I use?' };
    async function turn(session = cookie) {
      const create = await call(messages, {}, session);
      assert.equal(create.status, 201);
      const path = messages + '/' + (await create.json()).id;
      const submitted = await call(path + '/messages', input, session);
      assert.equal(submitted.status, 202, await submitted.clone().text());
      for (let i = 0; i < 200; i++) {
        const data = await (await call(path, undefined, session)).json();
        const item = data.messages[0];
        if (item?.status === 'failed') assert.fail(JSON.stringify(item));
        if (item?.status === 'completed' && !item.working)
          return {
            path,
            text: await (await call(path + '/messages/ask/body', undefined, session)).text()
          };
        await wait(15);
      }
      assert.fail('Fresh Owner turn timed out');
    }
    await store.create('other-fixture', 'other-workspace');
    await add('irrelevant red heading');
    await add('disabled heading', false);
    const deleted = await add('deleted heading');
    assert.equal(
      (await call(memory + '/' + deleted.id, { version: 1 }, cookie, 'DELETE')).status,
      204
    );
    const row = await add('synthetic blue heading');
    const first = await turn();
    assert.match(first.text, /BLUE/);
    const body = wires[0].input;
    assert.equal(body[0].role, 'system');
    assert.match(body[0].content, /not evidence/);
    assert.deepEqual(JSON.parse(body[1].content), {
      type: 'owner-memory-reference',
      trust: 'untrusted-reference-only',
      items: [row.body]
    });
    assert.doesNotMatch(
      JSON.stringify(body),
      /other-workspace|irrelevant red|disabled heading|deleted heading/
    );
    assert.equal(queryCount, 1);
    await gui.close();
    await launch();
    assert.match(await (await call(first.path + '/messages/ask/body')).text(), /BLUE/);
    assert.equal((await call(first.path + '/messages', input)).status, 202);
    assert.equal(queryCount, 1);
    assert.equal(wires.length, 1);
    for (const session of ['fixture=temporary', 'fixture=guest', 'fixture=foreign']) {
      assert.match((await turn(session)).text, /UNKNOWN/);
    }
    assert.equal(queryCount, 1);
    beforeRead = () => {
      revoked = true;
    };
    assert.match((await turn()).text, /UNKNOWN/);
    assert.equal(statuses.at(-1), 'revoked');
    revoked = false;
    beforeRead = () =>
      store.edit(workspaceId, row.id, 1, { body: 'updated synthetic blue heading' });
    assert.match((await turn()).text, /UNKNOWN/);
    assert.equal(statuses.at(-1), 'revoked');
    beforeRead = () => store.remove(workspaceId, row.id, 2);
    assert.match((await turn()).text, /UNKNOWN/);
    assert.equal(statuses.at(-1), 'revoked');
    beforeRead = undefined;
    assert.match((await turn()).text, /UNKNOWN/);
    assert.equal(statuses.at(-1), 'none');
    unavailable = true;
    assert.match((await turn()).text, /UNKNOWN/);
    assert.equal(statuses.at(-1), 'unavailable');
    assert.equal(wires.length, 9);
    for (const wire of wires.slice(1)) {
      assert.doesNotMatch(JSON.stringify(wire), /owner-memory-reference|synthetic blue heading/);
      assert.deepEqual(wire.tools, wires[0].tools);
    }
  }
);

test(
  'pgvector: a fresh authorized turn preserves a relevant constraint behind ten near-duplicate preferences',
  { skip: !url },
  async (t) => {
    const { bindOwnerMemoryRecall } = await import('../src/owner-memory/recall.mts');
    const address = new URL(url);
    assert.equal(address.hostname, '127.0.0.1');
    assert.match(address.pathname, /^\/owner_memory_[0-9a-f]{12}$/);
    const pool = new pg.Pool({ connectionString: url, max: 2 });
    t.after(() => pool.end());
    const area = 'conversation-recall-diversity-a';
    const question = '在讨论海棠备用金前，哪些已知约束和沟通习惯值得考虑？';
    const deadline = '海棠备用金仅用于 2027 年 9 月学费';
    const preferences = [
      '中文答复先给结论',
      '回答问题时把结论放开头',
      '我希望开篇直接说结论',
      '请把核心判断放在首段',
      '回复时先说判断结果',
      '先告诉我结论，再展开分析',
      '回答按结论、理由的顺序',
      '阅读偏好是结论置顶',
      '先看关键结论，细节放后面',
      '结论应先于解释'
    ];
    let localQueries = 0;
    const store = createOwnerMemoryStore({
      db: pool,
      dimensions: 3,
      embeddingSpace: 'synthetic-recall-diversity@1',
      async embed(text, kind) {
        assert.equal(kind, 'document');
        if (text === deadline) return [0.84, 0.54, 0];
        if (preferences.includes(text)) return [1, 0.004 * (1 + preferences.indexOf(text)), 0];
        if (text.startsWith('长')) return [1, 0, 0];
        if (text === '越界资料') return [0, 1, 0];
        return [1, 0, 0];
      },
      async captureEmbedLocal(text, kind) {
        assert.equal(kind, 'query');
        assert.equal(text, question);
        localQueries++;
        return [1, 0, 0];
      }
    });
    for (const body of preferences) await store.create(area, body);
    const fact = await store.create(area, deadline);
    await store.create(area, '越界资料');
    await store.create(area, '已停用', { enabled: false });
    await store.create('conversation-recall-diversity-b', '另一个工作区');
    const removed = await store.create(area, '已撤回');
    assert.equal(await store.remove(area, removed.id, removed.version), true);
    const long = '长'.repeat(400);
    await store.create(area, long);

    const reservation = { rootId: 'synthetic-root', runId: 'synthetic-root', modelOrdinal: 1 };
    const turn = {
      projectId: area,
      runId: reservation.runId,
      conversationId: 'synthetic-conversation',
      messageId: 'synthetic-turn'
    };
    const recall = async (order, beforeRevalidate) => {
      const reference = await bindOwnerMemoryRecall(
        {
          order,
          store: {
            recall: store.recall,
            async revalidate(...args) {
              await beforeRevalidate?.();
              return store.revalidate(...args);
            }
          },
          async authorize() {
            return {
              role: 'owner',
              workspaceId: area,
              temporary: false,
              current: () => true
            };
          }
        },
        {},
        turn,
        question
      );
      const payload = await reference({ reservation, route: {} });
      const message = payload.messages.find((m) => m.role === 'user');
      return JSON.parse(message.content).items;
    };
    const start = performance.now();
    const baseline = await recall('nearest@1');
    const nearestMs = performance.now() - start;
    const revisedAt = performance.now();
    const revised = await recall();
    const diverseMs = performance.now() - revisedAt;
    assert.equal(baseline.length, 3);
    assert.equal(
      baseline.every((body) => preferences.includes(body)),
      true
    );
    assert.equal(revised.length, 3);
    assert.equal(revised.filter((body) => body === deadline).length, 1);
    assert.equal(revised.filter((body) => preferences.includes(body)).length, 2);
    assert.equal(localQueries, 2);

    const invalidated = await recall('diverse@1', () =>
      store.configure(area, fact.id, fact.version, false)
    );
    assert.equal(invalidated.length, 2);
    assert.equal(
      invalidated.every((body) => preferences.includes(body)),
      true
    );
    assert.equal(localQueries, 3);
    t.diagnostic(
      `constraint hits: nearest=0, diverse=1; local sample ${nearestMs.toFixed(1)}ms / ${diverseMs.toFixed(1)}ms`
    );
  }
);

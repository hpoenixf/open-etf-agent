import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, rm } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import pg from 'pg';
import { resolve } from 'node:path';
import { createLocalGuiWorkspace } from '../src/gui-host/server.mts';
import { createRecommendationWorker } from '../src/home-recommendations/engine.mts';
import { openPostgresDailyWatch } from '../src/gui-host/daily-postgres.mts';
import { prepareGuiLiveConfig } from '../src/gui-host/live-config.mts';
import { createResearchProject } from '../src/research-project/project.mts';
import { inspectConversationMessage, readConversationBody } from '../src/conversation/service.mts';
import { createPgRecommendationStore } from '../src/home-recommendations/postgres.mts';
import { createServer } from 'node:http';
import { once } from 'node:events';

const connectionString = process.env.OPEN_ETF_HOME_TEST_PG_URL;
if (connectionString) {
  const url = new URL(connectionString);
  // Same dedicated fixture scope as the native Home acceptance harness.
  assert.equal(url.protocol, 'postgresql:');
  assert.equal(url.hostname, '127.0.0.1');
  assert.match(url.pathname, /^\/home_rec_[0-9a-f]{12}$/);
  assert.equal(url.username, 'home_fixture_' + url.pathname.slice(-12));
  assert.equal(url.search, '');
}
const answer = '候选验证：合成普通回答';
const digest = (text) => createHash('sha256').update(text).digest('hex');

test(
  'real PostgreSQL owner Home: cached pages, bound Watch and chat receipts, and no scheduler',
  {
    skip:
      (!connectionString || !process.env.GUI_HOME_PLAYWRIGHT || !process.env.GUI_HOME_CHROMIUM) &&
      'requires the disposable Home PG fixture and local Playwright + Chromium',
    timeout: 50000
  },
  async (t) => {
    await mkdir('test-output', { recursive: true });
    const projectDir = await mkdtemp(resolve('test-output/owner-home-receipt-'));
    const env = { ETF_GUI_PROVIDER_KEY: 'synthetic-no-network' };
    const liveConfig = {
      gateway: {
        provider: 'opencode-go-owner',
        endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
        model: 'synthetic-home',
        apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
      },
      limits: { model: 2 }
    };
    const keys = {
      OPEN_ETF_AGENT_RUNTIME_STORE: 'postgres',
      OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: connectionString
    };
    const previous = Object.fromEntries(Object.keys(keys).map((k) => [k, process.env[k]]));
    Object.assign(process.env, keys);
    t.after(async () => {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
    t.after(() => rm(projectDir, { recursive: true, force: true }));
    const project = await createResearchProject({
      directory: projectDir,
      config: prepareGuiLiveConfig(liveConfig, env).config
    });
    assert.equal(project.persistence, 'postgres@1');
    const database = { connectionString, workspace: project.projectId };
    const scope = { workspaceId: project.projectId, ownerId: randomUUID() };
    const guest = { workspaceId: project.projectId, ownerId: randomUUID(), role: 'guest' };
    const cookie = 'owner=fixture-home';
    const guestCookie = 'owner=fixture-guest';
    const canUse = (c) => [cookie, guestCookie].includes(c);
    const resolveSession = async (req, projectId) => {
      assert.equal(projectId, project.projectId);
      if (req.headers.get('cookie') === cookie) return { ...scope, role: 'owner' };
      return req.headers.get('cookie') === guestCookie ? guest : null;
    };
    const now = () => new Date('2026-12-12T02:00:00Z');
    const queries = [];
    const calls = [];
    const pool = new pg.Pool({ connectionString, max: 2 });
    t.after(() => pool.end());
    assert.deepEqual(
      (
        await pool.query(
          'SELECT rolsuper,rolcreaterole,rolcreatedb,rolbypassrls FROM pg_roles WHERE rolname=current_user'
        )
      ).rows,
      [{ rolsuper: false, rolcreaterole: false, rolcreatedb: false, rolbypassrls: false }]
    );
    const store = createPgRecommendationStore(pool);
    const verifyScope = (s) => assert.deepEqual(s, scope);
    const savedPayload = async (db = pool) =>
      (
        await db.query(
          "SELECT ((batches->0) - 'consumed')::text AS body FROM home_recommendation_feeds WHERE workspace_id=$1 AND owner_id=$2",
          [scope.workspaceId, scope.ownerId]
        )
      ).rows[0]?.body;
    // Fault-inject the formerly stored stale proof at the read edge only. The
    // actual PG Watch writer must reject before inserting; the published batch
    // stays byte-for-byte unchanged and its ordinary read can be retried.
    let verifyStale = false;
    const hostStore = {
      ...store,
      async read(s) {
        const batches = await store.read(s);
        return verifyStale
          ? batches.map((batch) => ({ ...batch, scheduleSetHash: 'b'.repeat(64) }))
          : batches;
      }
    };
    const watch = await openPostgresDailyWatch(projectDir, database, true, () => +now());
    let gui,
      browser,
      transportCount = 0,
      emailCount = 0;
    const server = createServer((req, res) => {
      // This is a synthetic authenticated host, not the public local listener.
      if (!canUse(req.headers.cookie)) {
        res.writeHead(404);
        res.end();
        return;
      }
      if (req.url.startsWith('/api/home-recommendations')) calls.push(req.url);
      return gui.handle(req, res);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    t.after(async () => {
      await browser?.close();
      watch.close();
      await gui?.close();
      await new Promise((r) => server.close(r));
    });
    gui = await createLocalGuiWorkspace({
      origin,
      projectDir,
      processRole: 'web',
      expectedExistingProjectId: project.projectId,
      dailyClock: () => +now(),
      env,
      liveConfig,
      homeRecommendations: { store: hostStore, resolveSession },
      onDailyCompleted() {
        emailCount++;
        throw Error('no email should run');
      },
      async fetchImpl(_url, { body }) {
        transportCount++;
        assert.ok(JSON.stringify(JSON.parse(body).messages).includes('合成问题 1'));
        return Response.json({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                role: 'assistant',
                content: answer
              }
            }
          ]
        });
      }
    });
    const worker = createRecommendationWorker({
      store,
      now,
      authorized: async (s) => (verifyScope(s), true),
      readContext: async (s) => {
        verifyScope(s);
        const snapshot = await watch.scheduleSnapshot();
        return {
          memories: ['合成摘要'],
          preferences: [],
          topics: ['已有方向'],
          schedules: [],
          scheduleSetHash: snapshot.scheduleSetHash
        };
      },
      model: async (input) => {
        queries.push(input);
        if (input.stage === 'generate') {
          return Array.from({ length: 30 }, (_, i) => ({
            title: '候选 ' + i,
            description: '合成项目测试证据 ' + i,
            prompt: '合成问题 ' + i,
            action: i === 0 ? 'schedule' : 'chat'
          }));
        }
        assert.match(input.system, /目标、范围和行动/);
        assert.equal(JSON.parse(input.data).candidates.length, 30);
        return Array.from({ length: 15 }, (_, i) => 'c' + (i + 1));
      }
    });
    assert.equal(
      await worker({ ownerId: scope.ownerId, workspaceId: scope.workspaceId }, 'Asia/Shanghai'),
      'published'
    );
    assert.equal(queries.length, 2);
    const [published] = await store.read(scope);
    assert.equal(published.items.length, 15);
    const originalBytes = await savedPayload();
    assert.ok(originalBytes);
    assert.equal(
      (
        await fetch(origin + '/api/home-recommendations', {
          headers: { cookie: guestCookie }
        })
      ).status,
      404
    );
    assert.equal(await savedPayload(), originalBytes);
    calls.length = 0;
    const { chromium } = await import(process.env.GUI_HOME_PLAYWRIGHT);
    browser = await chromium.launch({
      executablePath: process.env.GUI_HOME_CHROMIUM,
      headless: true
    });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.route('**/*', (r) =>
      new URL(r.request().url()).origin === origin ? r.continue() : r.abort()
    );
    await context.addCookies([{ name: 'owner', value: 'fixture-home', url: origin }]);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(origin);
    const cards = page.locator('.home-feed-card');
    await cards.first().waitFor({ state: 'visible' });
    assert.equal(await cards.count(), 3);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= 390), true);
    await page.setViewportSize({ width: 1440, height: 900 });
    for (let i = 0; i < 5; i++) await page.locator('#home-feed-next').click();
    assert.match(await cards.first().innerText(), /候选 0/);
    assert.deepEqual(calls, ['/api/home-recommendations']);
    const batchId = published.batchId;
    const denied = await page.evaluate(async (bid) => {
      const r = await fetch('/api/home-recommendations/consume', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          batchId: bid,
          id: 'c1',
          receipt: { kind: 'schedule', watchId: 'w' + 'c'.repeat(24) }
        })
      });
      return [r.status, (await r.json()).error];
    }, batchId);
    assert.deepEqual(denied, [409, 'HOME_ACTION_UNCONFIRMED']);
    assert.deepEqual((await store.read(scope))[0].consumed, []);
    const scheduleCard = cards.filter({ hasText: '候选 0' });
    const openSchedule = async () => {
      await scheduleCard.click();
      await page.locator('#daily-save:not(:disabled)').waitFor();
    };
    await openSchedule();
    await page.locator('#schedule-cancel').click();
    assert.deepEqual(await watch.list(), []);
    assert.deepEqual((await store.read(scope))[0].consumed, []);
    await openSchedule();
    await page.locator('#daily-time').fill('22:31');
    const forgedWrite = await page.evaluate(
      async ({ batchId, requestId }) => {
        const post = async (question, homeRecommendation) => {
          const r = await fetch('/api/daily-watch', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              requestId,
              question,
              localTime: '22:31',
              enabled: true,
              homeRecommendation
            })
          });
          return [r.status, (await r.json()).error];
        };
        return [
          await post('合成问题 0', { batchId, id: 'c1', scheduleSetHash: 'c'.repeat(64) }),
          await post('Forged prompt', { batchId, id: 'c1' })
        ];
      },
      {
        batchId,
        requestId:
          'w' +
          digest(JSON.stringify(['home-watch@1', project.projectId, batchId, 'c1'])).slice(0, 24)
      }
    );
    assert.deepEqual(forgedWrite, [
      [400, 'HOME_SCHEDULE_RECOMMENDATION_INVALID'],
      [409, 'HOME_SCHEDULE_RECOMMENDATION_STALE']
    ]);
    verifyStale = true;
    const rejected = page.waitForResponse(
      (r) => r.url().endsWith('/api/daily-watch') && r.request().method() === 'POST'
    );
    await page.locator('#daily-save').click();
    const stale = await rejected;
    assert.equal(stale.status(), 409);
    assert.equal((await stale.json()).error, 'HOME_SCHEDULE_RECOMMENDATION_STALE');
    await page.locator('#schedule-status').filter({ hasText: '未创建重复任务' }).waitFor();
    assert.deepEqual(await watch.list(), []);
    assert.deepEqual((await store.read(scope))[0].consumed, []);
    verifyStale = false;
    assert.equal(await savedPayload(), originalBytes);
    const saved = page.waitForResponse((r) =>
      r.url().endsWith('/api/home-recommendations/consume')
    );
    await page.locator('#daily-save').click();
    const savedWatch = await saved;
    assert.equal(savedWatch.status(), 200);
    const [row] = await watch.list();
    assert.equal(savedWatch.request().postDataJSON().receipt.watchId, row.id);
    assert.deepEqual(
      [row.question, row.localTime, row.emailEnabled, row.history],
      ['合成问题 0', '22:31', false, []]
    );
    assert.deepEqual((await store.read(scope))[0].consumed, ['c1']);
    assert.equal(transportCount, 0);
    const chatSaved = page.waitForResponse((r) =>
      r.url().endsWith('/api/home-recommendations/consume')
    );
    await cards
      .filter({ hasText: '候选 1', has: page.getByText('发起对话') })
      .first()
      .click();
    const savedChat = await chatSaved;
    assert.equal(savedChat.status(), 200);
    const receipt = savedChat.request().postDataJSON().receipt;
    assert.equal(receipt.kind, 'chat');
    const { runId, ...message } = receipt;
    delete message.kind;
    const original = { ...message, projectDir };
    await page.getByText(answer, { exact: true }).waitFor();
    const [before, turn] = await Promise.all([
      readConversationBody(original),
      inspectConversationMessage(original)
    ]);
    assert.equal(turn.runId, runId);
    assert.equal(turn.status, 'completed');
    assert.deepEqual(before.body, { text: answer, sha256: digest(answer), revision: 1 });
    const cold = new pg.Client({ connectionString });
    await cold.connect();
    const coldWatch = await openPostgresDailyWatch(projectDir, database, false, () => +now());
    try {
      assert.deepEqual(await coldWatch.list(), [row]);
      assert.deepEqual((await createPgRecommendationStore(cold).read(scope))[0].consumed, [
        'c1',
        'c2'
      ]);
      assert.equal(await savedPayload(cold), originalBytes);
      assert.deepEqual(await readConversationBody(original), before);
    } finally {
      coldWatch.close();
      await cold.end();
    }
    assert.deepEqual(
      (await readdir(projectDir, { recursive: true })).filter((file) =>
        /\.(?:sqlite3?|db)(?:-wal|-shm)?$/.test(file)
      ),
      []
    );
    assert.equal(queries.length, 2);
    assert.equal(emailCount, 0);
    assert.equal(transportCount, 1); // Injected fixture only.
    assert.deepEqual(pageErrors, []);
    assert.equal((await fetch(origin + '/api/home-recommendations')).status, 404);
  }
);

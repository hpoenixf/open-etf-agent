import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createLocalGuiWorkspace } from '../src/gui-server.mjs';
import { createRecommendationWorker } from '../src/home-recommendations/engine.mts';
import {
  createHomeRecommendationHandler,
  createHomeScheduleLookup
} from '../src/home-recommendations/http.mts';
import { openGuiDailyWatch } from '../src/gui-daily-watch.mjs';
import { createServer } from 'node:http';
import { once } from 'node:events';

test(
  'real candidate owner Home: cached pages, native task/chat receipts, and no worker or network',
  { skip: !process.env.GUI_HOME_PLAYWRIGHT },
  async (t) => {
    await mkdir('test-output', { recursive: true });
    const projectDir = await mkdtemp(resolve('test-output/owner-home-receipt-'));
    const scope = { role: 'owner', workspaceId: 'fixture-project', ownerId: 'fixture-owner' };
    const cookie = 'owner=fixture-home';
    const canUse = (c) => c === cookie;
    const resolveSession = async (req) => (canUse(req.headers.get('cookie')) ? scope : null);
    const now = () => new Date('2026-12-12T02:00:00Z');
    const queries = [];
    const batches = [];
    const calls = [];
    const consumed = [];
    let nonce = null;
    const verifyScope = (s) =>
      assert.deepEqual(s, { workspaceId: scope.workspaceId, ownerId: scope.ownerId });
    const store = {
      async claim(s, slot, token) {
        verifyScope(s);
        if (nonce) return false;
        nonce = [slot, token];
        return true;
      },
      async publish(s, slot, token, batch) {
        verifyScope(s);
        assert.deepEqual([slot, token], nonce);
        batches.push(batch);
        return true;
      },
      async read(s) {
        verifyScope(s);
        return structuredClone(batches);
      },
      async consume(s, bid, id) {
        verifyScope(s);
        const batch = batches.find((b) => b.batchId === bid);
        if (!batch?.items.some((c) => c.id === id)) return false;
        if (!batch.consumed.includes(id)) {
          batch.consumed.push(id);
          consumed.push(id);
        }
        return true;
      }
    };
    let gui,
      watch,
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
      watch?.close();
      await gui?.close();
      await new Promise((r) => server.close(r));
      await rm(projectDir, { recursive: true, force: true });
    });
    let scheduleAllowed = true;
    const route = createHomeRecommendationHandler({ store, resolveSession, trustedOrigin: origin });
    gui = await createLocalGuiWorkspace({
      origin,
      projectDir,
      processRole: 'web',
      dailyClock: () => +now(),
      env: { ETF_GUI_PROVIDER_KEY: 'synthetic-no-network' },
      liveConfig: {
        gateway: {
          provider: 'opencode-go-owner',
          endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
          model: 'synthetic-home',
          apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
        },
        limits: { model: 2 }
      },
      homeRecommendations: {
        available: (req) => canUse(req.headers.cookie),
        handle: route,
        resolveSchedule: createHomeScheduleLookup({
          store,
          resolveSession: async (req) => (scheduleAllowed ? resolveSession(req) : null)
        })
      },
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
                content: '候选验证：合成普通回答'
              }
            }
          ]
        });
      }
    });
    watch = await openGuiDailyWatch(projectDir, { now: () => +now() });
    const worker = createRecommendationWorker({
      store,
      now,
      authorized: async (s) => (verifyScope(s), true),
      readContext: async (s) => {
        verifyScope(s);
        const snapshot = watch.scheduleSnapshot();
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
    assert.equal(batches[0].items.length, 15);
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
    await page.goto(origin);
    const cards = page.locator('.home-feed-card');
    await cards.first().waitFor({ state: 'visible' });
    assert.equal(await cards.count(), 3);
    for (let i = 0; i < 5; i++) await page.locator('#home-feed-next').click();
    assert.match(await cards.first().innerText(), /候选 0/);
    assert.deepEqual(calls, ['/api/home-recommendations']);
    const batchId = batches[0].batchId;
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
    assert.deepEqual(consumed, []);
    const scheduleCard = cards.filter({ hasText: '候选 0' });
    const openSchedule = async () => {
      await scheduleCard.click();
      await page.locator('#daily-save:not(:disabled)').waitFor();
    };
    await openSchedule();
    await page.locator('#schedule-cancel').click();
    assert.equal(watch.list().length, 0);
    assert.equal(consumed.length, 0);
    await openSchedule();
    await page.locator('#daily-time').fill('22:31');
    scheduleAllowed = false;
    await page.locator('#daily-save').click();
    await page.locator('#schedule-status').filter({ hasText: '未创建重复任务' }).waitFor();
    assert.equal(watch.list().length, 0);
    assert.equal(consumed.length, 0);
    scheduleAllowed = true;
    const saved = page.waitForResponse((r) =>
      r.url().endsWith('/api/home-recommendations/consume')
    );
    await page.locator('#daily-save').click();
    assert.equal((await saved).status(), 200);
    const row = watch.list()[0];
    assert.deepEqual(
      [row.question, row.localTime, row.emailEnabled, row.history],
      ['合成问题 0', '22:31', false, []]
    );
    assert.deepEqual(consumed, ['c1']);
    assert.equal(transportCount, 0);
    const chatSaved = page.waitForResponse((r) =>
      r.url().endsWith('/api/home-recommendations/consume')
    );
    await cards
      .filter({ hasText: '候选 1', has: page.getByText('发起对话') })
      .first()
      .click();
    assert.equal((await chatSaved).status(), 200);
    await page.getByText('候选验证：合成普通回答', { exact: true }).waitFor();
    assert.deepEqual(consumed, ['c1', 'c2']);
    assert.equal(queries.length, 2);
    assert.equal(emailCount, 0);
    assert.equal(transportCount, 1); // Injected fixture only.
    assert.deepEqual(pageErrors, []);
    assert.equal((await fetch(origin + '/api/home-recommendations')).status, 404);
  }
);

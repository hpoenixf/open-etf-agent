import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { startLocalGui } from '../src/gui-server.mjs';
import { openGuiDailyWatch } from '../src/gui-daily-watch.mjs';
import { OPENCODE_GO_CURRENT_ENDPOINT, OPENCODE_GO_OWNER_PROVIDER } from '../src/gateway.mjs';
import {
  createHomeRecommendationHandler,
  createHomeScheduleLookup
} from '../src/home-recommendations/http.mts';

const owner = { role: 'owner', ownerId: 'owner-fixture', workspaceId: 'fixture' };
const ownerCookie = 'owner=fixture';
const batchId = '00000000-0000-0000-0000-000000000001';
const ref = { batchId, id: 'c1' };
const card = {
  ...ref,
  title: '新监控',
  description: '近期变化',
  prompt: '每周核对公共指标',
  action: 'schedule'
};
const input = { question: card.prompt, localTime: '14:00', enabled: true };

async function setup(t, { unsupported = false } = {}) {
  const dir = resolve('test-output');
  await mkdir(dir, { recursive: true });
  const root = await mkdtemp(resolve(dir, 'home-schedule-stale-'));
  let batches = [],
    beforeCheck = null,
    reads = 0,
    modelCalls = 0,
    gui,
    second,
    handler;
  const store = {
    async read(s) {
      assert.equal(s.ownerId, owner.ownerId);
      assert.equal(s.workspaceId, owner.workspaceId);
      reads++;
      return batches;
    },
    async consume() {
      assert.fail('the schedule endpoint cannot consume the card');
    }
  };
  const resolveSession = async (request) =>
    request.headers.get('cookie') === ownerCookie ? owner : null;
  const authorizeSchedule = createHomeScheduleLookup({ store, resolveSession });
  const homeRecommendations = {
    available: (r) => r.headers.cookie === ownerCookie,
    async handle(req, verifyReceipt) {
      handler ??= createHomeRecommendationHandler({
        trustedOrigin: gui.origin,
        resolveSession,
        store
      });
      return handler(req, verifyReceipt);
    },
    ...(!unsupported
      ? {
          async resolveSchedule(r, ref, question) {
            const hash = await authorizeSchedule(r, ref, question);
            if (beforeCheck) await beforeCheck();
            return hash;
          }
        }
      : {})
  };
  gui = await startLocalGui({
    projectDir: root,
    processRole: 'web',
    homeRecommendations,
    env: { ETF_GUI_PROVIDER_KEY: 'synthetic-fixture' },
    liveConfig: {
      gateway: {
        provider: OPENCODE_GO_OWNER_PROVIDER,
        endpoint: OPENCODE_GO_CURRENT_ENDPOINT,
        model: 'glm-5.3-flash',
        apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
      },
      limits: { model: 4 }
    },
    fetchImpl() {
      modelCalls++;
      throw Error('a draft or stale response never calls a model');
    }
  });
  second = await openGuiDailyWatch(root);
  t.after(async () => {
    second.close();
    await gui.close();
    await rm(root, { recursive: true, force: true });
  });
  const call = (path, body, cookie = ownerCookie) =>
    fetch(gui.origin + path, {
      headers: {
        cookie,
        ...(body ? { origin: gui.origin, 'content-type': 'application/json' } : {})
      },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {})
    });
  const caps = await (await call('/api/workspace')).json();
  const id =
    'w' +
    createHash('sha256')
      .update(JSON.stringify(['home-watch@1', caps.projectId, batchId, ref.id]))
      .digest('hex')
      .slice(0, 24);
  const prime = (items = [card]) => {
    batches = [
      {
        batchId,
        generatedAt: '2026-12-10T00:00:00Z',
        items,
        consumed: [],
        scheduleSetHash: second.scheduleSnapshot().scheduleSetHash
      }
    ];
  };
  return {
    second,
    prime,
    caps,
    id,
    call,
    get modelCalls() {
      return modelCalls;
    },
    get reads() {
      return reads;
    },
    expire: () => {
      batches = [];
    },
    hook: (fn) => {
      beforeCheck = fn;
    },
    request: (extra = {}, cookie = ownerCookie) =>
      call(
        '/api/daily-watch',
        { ...input, requestId: id, homeRecommendation: ref, ...extra },
        cookie
      )
  };
}

test('late ordinary Watch committed during recommendation lookup blocks the recommended save with no consume', async (t) => {
  const f = await setup(t);
  f.prime();
  const publicBatch = await (await f.call('/api/home-recommendations')).json();
  assert.equal(publicBatch.items.length, 1);
  assert.equal(JSON.stringify(publicBatch).includes('scheduleSetHash'), false);
  // Independent SQLite connection; this is committed after the authorized round read
  // but before the targeted save. No string equality or new selector call is used.
  f.hook(() => f.second.save({ ...input, question: '一个不同措辞的实际目标' }));
  const stale = await f.request();
  assert.equal(stale.status, 409);
  assert.deepEqual(await stale.json(), { error: 'HOME_SCHEDULE_RECOMMENDATION_STALE' });
  assert.equal(f.second.list().length, 1);
  assert.notEqual(f.second.list()[0].id, f.id);
  assert.equal(f.modelCalls, 0);
});

test('same-card successful retry wins ahead of changed/evicted round; differing replay cannot overwrite', async (t) => {
  const f = await setup(t);
  f.prime();
  assert.ok(f.caps.capabilities.includes('home-recommendations-schedule'));
  const first = await f.request();
  assert.equal(first.status, 201);
  const saved = await first.json();
  assert.equal(saved.id, f.id);
  const seen = f.reads;
  f.expire();
  f.second.save({ ...input, question: 'unrelated other schedule' });
  const retry = await f.request();
  assert.equal(retry.status, 201);
  assert.deepEqual(await retry.json(), saved);
  assert.equal(f.reads, seen, 'existing receipt does not require access to an evicted round');
  const mismatch = await f.request({ question: 'different user edit' });
  assert.equal(mismatch.status, 409);
  assert.deepEqual(await mismatch.json(), { error: 'GUI_DAILY_ID_CONFLICT' });
  assert.equal(f.second.list().length, 2);
  assert.equal(f.modelCalls, 0);
});

test('invalid card action, foreign scope and mismatched deterministic key cannot make a Watch', async (t) => {
  const f = await setup(t);
  f.prime([{ ...card, action: 'chat' }]);
  assert.equal((await f.request()).status, 409);
  assert.equal((await f.request({}, 'unknown=owner')).status, 404);
  assert.equal((await f.request({ requestId: 'w000000000000000000000000' })).status, 400);
  assert.equal(
    (await f.request({ homeRecommendation: { ...ref, scheduleSetHash: '0'.repeat(64) } })).status,
    400
  );
  assert.deepEqual(f.second.list(), []);
});

test('unsupported host does not advertise or perform recommendation saves; ordinary scheduling survives', async (t) => {
  const f = await setup(t, { unsupported: true });
  f.prime();
  assert.ok(f.caps.capabilities.includes('home-recommendations'));
  assert.ok(!f.caps.capabilities.includes('home-recommendations-schedule'));
  const result = await f.request();
  assert.equal(result.status, 503);
  assert.deepEqual(await result.json(), { error: 'HOME_SCHEDULE_GUARD_UNAVAILABLE' });
  assert.deepEqual(f.second.list(), []);
  assert.equal((await f.call('/api/daily-watch', input)).status, 201);
  assert.equal(f.second.list().length, 1);
});

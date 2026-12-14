import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createRecommendationWorker,
  getRecommendationBatch,
  localSlot
} from '../src/home-recommendations/engine.mts';
import { createHomeRecommendationHandler } from '../src/home-recommendations/http.mts';

const scope = { workspaceId: 'sandbox-a', ownerId: 'owner-a' };
const origin = 'https://example.invalid';
const context = {
  memories: ['关注费率变化'],
  preferences: ['希望结论简短'],
  topics: ['对比 A 和 B 的费率'],
  schedules: ['每周比较 A 和 B 的费率']
};
const cards = Array.from({ length: 30 }, (_, i) => ({
  title: '研究方向 ' + i,
  description: '检查新的公开资料 ' + i,
  prompt: '解读资料 ' + i,
  action: i % 2 ? 'schedule' : 'chat'
}));
function memoryStore() {
  const rows = new Map(),
    key = (s) => JSON.stringify([s.workspaceId, s.ownerId]);
  return {
    async claim(s, slot, token) {
      const k = key(s),
        r = rows.get(k);
      if (r && r.slot >= slot) return false;
      rows.set(k, { slot, token, saved: r?.saved ?? [] });
      return true;
    },
    async publish(s, slot, token, b) {
      const r = rows.get(key(s));
      if (!r || r.slot !== slot || r.token !== token) return false;
      r.saved = [structuredClone(b), ...r.saved].slice(0, 2);
      return true;
    },
    async read(s) {
      return structuredClone(rows.get(key(s))?.saved ?? []);
    },
    async consume(s, bid, id) {
      const b = rows.get(key(s))?.saved.find((x) => x.batchId === bid);
      if (!b?.items.some((x) => x.id === id)) return false;
      if (!b.consumed.includes(id)) b.consumed.push(id);
      return true;
    }
  };
}
function fixture(adjust = {}) {
  let at = new Date('2026-12-10T00:00:00Z');
  const calls = [];
  const store = memoryStore();
  const worker = createRecommendationWorker({
    store,
    model: async (req) => {
      calls.push(req);
      return req.stage === 'generate' ? cards : Array.from({ length: 15 }, (_, i) => 'c' + (i + 4));
    },
    readContext: async () => context,
    authorized: async () => true,
    now: () => at,
    ...adjust
  });
  return { store, worker, calls, at: (s) => (at = new Date(s)) };
}
function api(store, session = scope) {
  const handle = createHomeRecommendationHandler({
    trustedOrigin: origin,
    resolveSession: async () => (session ? { role: 'owner', ...session } : null),
    store
  });
  return (request, verify = async () => true) => handle(request, verify);
}
const req = (path = '', extra = {}) =>
  new Request(origin + '/api/home-recommendations' + path, extra);
const post = (batchId, id, headers = { origin, 'content-type': 'application/json' }) =>
  req('/consume', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      batchId,
      id,
      receipt: { kind: 'schedule', watchId: 'w' + 'a'.repeat(24) }
    })
  });

test('independent selector sees current owner topics and schedules (including creation during generation); only candidate IDs are published', async () => {
  const history = [];
  let snapshots = 0;
  const { worker, store } = fixture({
    readContext: async (s) => {
      assert.deepEqual(s, scope);
      snapshots++;
      return {
        ...context,
        topics: snapshots === 1 ? context.topics : ['刚刚新建的主题'],
        secret: 'never serialize'
      };
    },
    model: async (x) => {
      history.push(x);
      if (x.stage === 'generate') return cards;
      return ['c7', 'c2'];
    }
  });
  assert.equal(await worker(scope, 'Asia/Shanghai'), 'published');
  assert.equal(history.length, 2);
  assert.notEqual(history[0].system, history[1].system);
  const q = JSON.parse(history[1].data);
  assert.equal(q.candidates.length, 30);
  assert.deepEqual(q.existingTopics, ['刚刚新建的主题']);
  assert.deepEqual(q.existingSchedules, context.schedules);
  assert.match(history[1].system, /目标、范围和行动/);
  assert.match(history[1].system, /同一批/);
  assert.match(history[1].system, /新进展/);
  assert.ok(
    history.every((x) => !x.data.includes('never serialize') && !x.data.includes(scope.ownerId))
  );
  assert.deepEqual(
    (await getRecommendationBatch(store, scope)).items.map((x) => x.id),
    ['c7', 'c2']
  );
});
test('two ticks in the same local slot race to a single model pair; homepage GET is cache-only, returns all fifteen', async () => {
  const f = fixture();
  const out = await Promise.all([
    f.worker(scope, 'Asia/Shanghai'),
    f.worker(scope, 'Asia/Shanghai')
  ]);
  assert.deepEqual(out.sort(), ['already-claimed', 'published']);
  const handle = api(f.store);
  const r = await handle(req());
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'private, no-store');
  const v = await r.json();
  assert.equal(v.batches.length, 1);
  assert.equal(v.items.length, 15);
  assert.equal(v.items.slice(12).length, 3);
  assert.deepEqual((await (await handle(req('?batchId=' + v.batchId))).json()).items, v.items);
  assert.equal(f.calls.length, 2);
});
test('completed round survives filter failure; invalid replies are not converted to a valid empty batch or retried immediately', async () => {
  for (const invalid of [['c3', 'c3'], ['c100'], Array(16).fill('c1'), {}, null]) {
    let second = false;
    const f = fixture({
      model: async (x) => (x.stage === 'generate' ? cards : second ? invalid : ['c1'])
    });
    assert.equal(await f.worker(scope, 'Asia/Shanghai'), 'published');
    const prev = await getRecommendationBatch(f.store, scope);
    second = true;
    f.at('2026-12-10T12:00:00Z');
    await assert.rejects(f.worker(scope, 'Asia/Shanghai'), /SELECTION_INVALID/);
    assert.deepEqual(await getRecommendationBatch(f.store, scope), prev);
    assert.equal(await f.worker(scope, 'Asia/Shanghai'), 'already-claimed');
  }
});
test('a genuine empty selection is persisted; only newest two completed batches remain switchable', async () => {
  const f = fixture({ model: async (x) => (x.stage === 'generate' ? cards : []) });
  const ids = [];
  for (const d of ['2026-12-10T00:00:00Z', '2026-12-10T12:00:00Z', '2026-12-11T00:00:00Z']) {
    f.at(d);
    await f.worker(scope, 'Asia/Shanghai');
    ids.push((await getRecommendationBatch(f.store, scope)).batchId);
  }
  const handle = api(f.store),
    r = await (await handle(req())).json();
  assert.deepEqual(r.items, []);
  assert.deepEqual(
    r.batches.map((b) => b.batchId),
    ids.slice(1).reverse()
  );
  assert.equal((await handle(req('?batchId=' + ids[0]))).status, 404);
  assert.equal((await handle(req('?batchId=' + ids[1]))).status, 200);
});
test('consumption is idempotent per owner and round, never crosses workspaces and never executes the action', async () => {
  const f = fixture();
  await f.worker(scope, 'Asia/Shanghai');
  const h = api(f.store),
    r = await (await h(req())).json(),
    id = r.items[0].id;
  for (const s of [
    { ...scope, ownerId: 'different' },
    { ...scope, workspaceId: 'different' }
  ]) {
    const other = api(f.store, s);
    assert.equal((await other(req('?batchId=' + r.batchId))).status, 404);
    assert.equal((await other(post(r.batchId, id))).status, 404);
    assert.deepEqual((await (await other(req())).json()).items, []);
  }
  const denied = await h(post(r.batchId, id), async () => false);
  assert.equal(denied.status, 409);
  assert.equal((await denied.json()).error, 'HOME_ACTION_UNCONFIRMED');
  assert.equal((await (await h(req())).json()).items.length, 15);
  for (let i = 0; i < 2; i++)
    assert.deepEqual(await (await h(post(r.batchId, id))).json(), { consumed: true });
  assert.equal((await (await h(req())).json()).items.length, 14);
  assert.equal((await h(post(r.batchId, 'c1'))).status, 404);
  assert.equal(f.calls.length, 2);
});
test('guest, third-party request, spoofed identity in body/query and missing Origin cannot read/mutate', async () => {
  const f = fixture(),
    h = api(f.store);
  assert.equal((await api(f.store, null)(req())).status, 404);
  assert.equal((await api(f.store, { ...scope, role: 'guest' })(req())).status, 404);
  assert.equal((await h(req('', { headers: { 'sec-fetch-site': 'cross-site' } }))).status, 403);
  assert.equal((await h(req('?ownerId=evil'))).status, 400);
  assert.equal(
    (await h(post('not-valid', 'c1', { 'content-type': 'application/json' }))).status,
    403
  );
  assert.equal(
    (
      await h(
        req('/consume', {
          method: 'POST',
          headers: { origin, 'content-type': 'application/json' },
          body: JSON.stringify({ id: 'c1', batchId: 'x', ownerId: 'other' })
        })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await h(
        req('/consume', {
          method: 'POST',
          headers: { origin, 'content-type': 'application/json' },
          body: 'x'.repeat(513)
        })
      )
    ).status,
    400
  );
  assert.equal(await h(new Request(origin + '/not-related')), null);
  assert.equal(f.calls.length, 0);
});
test('wrong-size generator output or access revocation between calls never publishes', async () => {
  const short = fixture({ model: async () => cards.slice(1) });
  await assert.rejects(short.worker(scope, 'Asia/Shanghai'), /GENERATION_INVALID/);
  let permit = true;
  let calls = 0;
  const f = fixture({
    authorized: async () => permit,
    model: async () => {
      calls++;
      permit = false;
      return cards;
    }
  });
  assert.equal(await f.worker(scope, 'Asia/Shanghai'), 'revoked');
  assert.equal(calls, 1);
  assert.deepEqual(await f.store.read(scope), []);
});
test('users in different timezones get independent local slots, including repeated DST hour', () => {
  assert.equal(localSlot(new Date('2026-12-10T00:00:00Z'), 'Asia/Shanghai'), '2026-12-10/1');
  assert.equal(localSlot(new Date('2026-12-10T00:00:00Z'), 'America/New_York'), '2026-12-09/1');
  assert.equal(localSlot(new Date('2026-12-10T07:00:00Z'), 'UTC'), null);
  const [a, b] = ['2026-11-01T05:30:00Z', '2026-11-01T06:30:00Z'].map((x) =>
    localSlot(new Date(x), 'America/New_York', [1, 20])
  );
  assert.equal(a, b);
  assert.equal(a, '2026-11-01/1');
});

test('revocation while assembling latest conflicts prevents sending that snapshot to a selector', async () => {
  let reads = 0,
    permit = true,
    calls = 0;
  const f = fixture({
    readContext: async () => {
      if (++reads === 2) permit = false;
      return context;
    },
    authorized: async () => permit,
    model: async () => {
      calls++;
      return cards;
    }
  });
  assert.equal(await f.worker(scope, 'Asia/Shanghai'), 'revoked');
  assert.equal(calls, 1);
  assert.deepEqual(await f.store.read(scope), []);
});

test('only the schedule snapshot that fed the filter can bind the server-held round', async () => {
  const firstHash = 'a'.repeat(64),
    selectedHash = 'b'.repeat(64);
  let reads = 0;
  const f = fixture({
    readContext: async () => ({
      ...context,
      scheduleSetHash: ++reads === 1 ? firstHash : selectedHash
    }),
    model: async (x) => {
      assert.doesNotMatch(x.data, new RegExp(firstHash + '|' + selectedHash));
      return x.stage === 'generate' ? cards : ['c2'];
    }
  });
  assert.equal(await f.worker(scope, 'Asia/Shanghai'), 'published');
  assert.equal((await f.store.read(scope))[0].scheduleSetHash, selectedHash);
  assert.doesNotMatch(
    JSON.stringify(await getRecommendationBatch(f.store, scope)),
    new RegExp(selectedHash)
  );
});

// This test proves what is sent to the independent selector, not the quality of
// any provider. Wording and intent differ; no title/keyword matcher runs here.
test('only the scripted selector’s distinct next step survives; stored context is not a card field', async () => {
  const candidates = structuredClone(cards);
  candidates[0].prompt = '说明 A 与 B 的收费差异';
  candidates[1].prompt = '每周跟踪 A 和 B 收取的费用';
  candidates[2].prompt = '列出 A 刚发布的新费率文件中的生效日期';
  const f = fixture({
    model: async ({ stage, data }) => {
      if (stage === 'generate') return candidates;
      const { existingTopics, existingSchedules, candidates: rows } = JSON.parse(data);
      assert.deepEqual(existingTopics, context.topics);
      assert.deepEqual(existingSchedules, context.schedules);
      assert.deepEqual(
        rows.slice(0, 3).map((r) => r.prompt),
        candidates.slice(0, 3).map((r) => r.prompt)
      );
      return ['c3'];
    }
  });
  await f.worker(scope, 'Asia/Shanghai');
  const [batch] = await f.store.read(scope);
  batch.items[0].internalNote = 'host-only';
  const result = await getRecommendationBatch({ read: async () => [batch] }, scope);
  assert.deepEqual(result.items, [{ id: 'c3', ...candidates[2] }]);
});

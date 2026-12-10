import test from 'node:test';
import assert from 'node:assert/strict';
import {
  refreshOwnerRecap as tick,
  projectOwnerRecap as read
} from '../src/recent-context/daily.mts';

const day = 86400000,
  now = Date.UTC(2026, 11, 11, 5),
  scope = { workspaceId: 'synthetic-workspace', ownerId: 'synthetic-owner' },
  route = 'synthetic-approved';
const message = (i, age = 0) => ({
  ...scope,
  id: 'm' + i,
  role: i % 2 ? 'user' : 'assistant',
  kind: 'owner-chat',
  visible: true,
  temporary: false,
  at: now - age - i,
  text: 'synthetic raw source ' + i
});
function fixture() {
  const state = {
    epoch: 'source-epoch-1',
    role: 'owner',
    temporary: false,
    approved: true,
    rows: [message(0), message(1, 3 * day), message(2, 6 * day)],
    claims: new Map(),
    digests: new Map(),
    calls: [],
    queries: [],
    reads: 0
  };
  const key = (s) => JSON.stringify([s.workspaceId, s.ownerId]);
  const host = {
    authorize: async (s, p, r) =>
      state.approved && r === route && key(s) === key(scope)
        ? {
            ...s,
            privateScope: true,
            role: state.role,
            temporary: state.temporary,
            routeId: r,
            privacyEpoch: state.epoch
          }
        : null,
    recent: async (s, q) => {
      state.queries.push(q);
      return state.rows
        .filter((r) => r.at > q.afterExclusive && r.at <= q.through)
        .slice(0, q.limit);
    },
    summarize: async (q) => {
      state.calls.push(q);
      return [{ kind: 'progress', text: 'New build is ready', refs: [0] }];
    },
    store: {
      claim: async (s, c) => {
        const k = key(s),
          old = state.claims.get(k);
        if (old?.slot >= c.slot) return false;
        state.claims.set(k, c);
        return true;
      },
      publish: async (s, c, d) => {
        if (state.claims.get(key(s))?.token !== c.token) return false;
        state.digests.set(key(s), d);
        return true;
      },
      read: async (s) => {
        state.reads++;
        return state.digests.get(key(s));
      }
    }
  };
  return { host, state };
}
const refresh = (h, at = now) => tick(h, scope, route, at, 'Asia/Shanghai');
test('7-day source-side limit 50; recent/ongoing bands; one summary for two consumers', async () => {
  const { host, state } = fixture();
  state.rows = [
    ...Array.from({ length: 48 }, (_, i) => message(i)),
    message(48, 3 * day),
    message(49, 6 * day),
    message(50, 6 * day),
    message(51, 7 * day)
  ];
  host.summarize = async (q) => {
    state.calls.push(q);
    return [
      { text: 'Completed prototype', kind: 'progress', refs: [0] },
      { text: 'Old one-off completion', kind: 'progress', refs: [48] },
      { text: 'Continue open project', kind: 'open-project', refs: [49] }
    ];
  };
  assert.equal(await refresh(host), 'published');
  assert.equal(state.calls.length, 1);
  assert.deepEqual(state.queries, [{ afterExclusive: now - 7 * day, through: now, limit: 50 }]);
  const q = state.calls[0];
  assert.equal(q.segments.length, 50);
  assert.equal(q.segments[47].band, 'recent');
  assert.equal(q.segments[48].band, 'ongoing-only');
  assert.equal(q.routeId, route);
  assert.deepEqual(q.tools, []);
  assert.equal(q.allowFallback, false);
  const a = await read(host, scope, 'normal-chat', route, now),
    b = await read(host, scope, 'recommendation-generation', route, now);
  assert.deepEqual(a, b);
  assert.equal(a.asOf, new Date(now).toISOString());
  assert.equal(a.sourceCount, 50);
  assert.equal(a.sourceSince, new Date(state.rows[49].at).toISOString());
  assert.equal(a.text, 'Completed prototype\nContinue open project');
  assert.deepEqual(a.grants, []);
  assert.doesNotMatch(JSON.stringify(a), /synthetic raw|Old one-off/);
  assert.equal(state.queries.length, 1);
});
test('same day ticks race: single paid call', async () => {
  const { host, state } = fixture();
  const results = await Promise.all(Array.from({ length: 8 }, () => refresh(host)));
  assert.equal(results.filter((x) => x === 'published').length, 1);
  assert.equal(state.calls.length, 1);
});
test('late result cannot overwrite next-day summary', async () => {
  const { host } = fixture();
  let start, release;
  const entered = new Promise((r) => {
      start = r;
    }),
    wait = new Promise((r) => {
      release = r;
    });
  let calls = 0;
  host.summarize = async () => {
    if (++calls === 1) {
      start();
      await wait;
      return [{ kind: 'decision', text: 'old', refs: [0] }];
    }
    return [{ kind: 'decision', text: 'new', refs: [0] }];
  };
  const slow = refresh(host);
  await entered;
  assert.equal(await refresh(host, now + day), 'published');
  release();
  assert.equal(await slow, 'superseded');
  assert.equal((await read(host, scope, 'normal-chat', route, now + day)).text, 'new');
});
test('unapproved route, temporary user, guest and independent reports never read or refresh', async () => {
  const { host, state } = fixture();
  const purposes = [
    'morning-brief',
    'evening-brief',
    'scheduled',
    'guest',
    'temporary',
    'refresh',
    'recommendation-select'
  ];
  for (const p of purposes) assert.equal(await read(host, scope, p, route, now), null);
  assert.equal(await read(host, scope, 'normal-chat', 'fallback', now), null);
  assert.equal(await read(host, { ...scope, ownerId: 'other' }, 'normal-chat', route, now), null);
  state.temporary = true;
  assert.equal(await refresh(host), 'denied');
  state.temporary = false;
  state.role = 'guest';
  assert.equal(await refresh(host), 'denied');
  assert.equal(state.queries.length, 0);
  assert.equal(state.reads, 0);
  assert.equal(state.calls.length, 0);
});
test('source edits or deletion revoke current summary; recheck even during a read', async () => {
  const { host, state } = fixture();
  await refresh(host);
  state.epoch += '-deleted';
  assert.equal(await read(host, scope, 'normal-chat', route, now), null);
  state.epoch = 'source-epoch-1';
  const real = host.store.read;
  host.store.read = async (s) => {
    const r = await real(s);
    state.epoch += '-revoked';
    return r;
  };
  assert.equal(await read(host, scope, 'normal-chat', route, now), null);
});
test('scope drift while summarizing does not publish', async () => {
  const { host, state } = fixture();
  host.summarize = async () => {
    state.approved = false;
    return [{ kind: 'progress', text: 'ignore me', refs: [0] }];
  };
  assert.equal(await refresh(host), 'revoked');
  assert.equal(state.digests.size, 0);
});
test('no hidden oversized result/raw source leak; cap is bytes, not characters', async () => {
  const { host } = fixture();
  host.summarize = async () =>
    Array.from({ length: 10 }, (_, i) => ({
      kind: 'decision',
      text: '合'.repeat(120) + i,
      refs: [0]
    }));
  assert.equal(await refresh(host), 'published');
  const d = await read(host, scope, 'normal-chat', route, now);
  assert.ok(Buffer.byteLength(d.text) <= 1600);
  assert.ok(d.text.endsWith('3'));
});
test('dirty source boundary fails closed before model dispatch', async () => {
  for (const row of [
    { ...message(0), ownerId: 'other' },
    { ...message(0), temporary: true },
    { ...message(0), visible: false },
    { ...message(0), kind: 'daily-brief' }
  ]) {
    const { host, state } = fixture();
    host.recent = async () => [row];
    await assert.rejects(refresh(host), /SOURCE_INVALID/);
    assert.equal(state.calls.length, 0);
  }
  const { host } = fixture();
  host.recent = async () => Array.from({ length: 51 }, (_, i) => message(i));
  await assert.rejects(refresh(host), /SOURCE_LIMIT/);
});
test('empty opt-in scope replaces prior content without paying; expired digest never served', async () => {
  const { host, state } = fixture();
  await refresh(host);
  assert.equal(await read(host, scope, 'normal-chat', route, now + day - 1), null);
  state.rows = [];
  assert.equal(await refresh(host, now + day), 'published');
  assert.equal(state.calls.length, 1);
  assert.equal(await read(host, scope, 'normal-chat', route, now + day), null);
});
test('source refs and long malformed model output cannot poison latest', async () => {
  const { host, state } = fixture();
  host.summarize = async () => [{ kind: 'progress', text: 'invented source', refs: [40] }];
  await assert.rejects(refresh(host), /SUMMARY_INVALID/);
  assert.equal(state.digests.size, 0);
});

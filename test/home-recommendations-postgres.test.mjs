import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import pg from 'pg';
import { openPostgresDailyWatch } from '../src/gui-host/daily-postgres.mts';
import { openGuiDailyWatch } from '../src/gui-host/daily-watch.mts';
import { createPgRecommendationStore } from '../src/home-recommendations/postgres.mts';

const url = process.env.OPEN_ETF_HOME_TEST_PG_URL;
// Only the explicit harness database is eligible. Never accept a platform/production DSN.
if (url) {
  const dsn = new URL(url);
  assert.equal(dsn.protocol, 'postgresql:');
  assert.equal(dsn.hostname, '127.0.0.1');
  assert.match(dsn.pathname, /^\/home_rec_[0-9a-f]{12}$/);
  assert.equal(dsn.username, 'home_fixture_' + dsn.pathname.slice(-12));
  assert.equal(dsn.search, '');
}
test(
  'real PostgreSQL: independent clients claim once, fence late results, retain two batches, and consume without lost updates',
  { skip: !url && 'use scripts/acceptance/home-recommendations-postgres.sh', timeout: 15000 },
  async () => {
    const first = new pg.Pool({ connectionString: url, max: 4 }),
      second = new pg.Pool({ connectionString: url, max: 4 });
    try {
      const stores = [createPgRecommendationStore(first), createPgRecommendationStore(second)];
      const [left, right] = stores;
      const scope = { workspaceId: 'test-workspace', ownerId: randomUUID() },
        other = { ...scope, workspaceId: 'another' };
      const pids = await Promise.all(
        [first, second].map((db) => db.query('SELECT pg_backend_pid() AS id'))
      );
      assert.notEqual(pids[0].rows[0].id, pids[1].rows[0].id);
      const tokens = Array.from({ length: 6 }, () => randomUUID());
      const claims = await Promise.all(
        tokens.map((t, i) => stores[i % 2].claim(scope, '2026-12-10/1', t))
      );
      assert.equal(claims.filter(Boolean).length, 1);
      const a = tokens[claims.indexOf(true)];
      const b = randomUUID(),
        c = randomUUID();
      const batch = (id) => ({
        batchId: id,
        generatedAt: new Date(0).toISOString(),
        items: ['c1', 'c2', 'c3'].map((id) => ({
          id,
          title: 'demo',
          description: 'demo',
          prompt: 'demo',
          action: 'chat'
        })),
        consumed: []
      });
      assert.equal(await left.publish(scope, '2026-12-10/1', a, batch(a)), true);
      assert.equal(await right.publish(scope, '2026-12-10/1', a, batch(a)), false);
      await right.claim(scope, '2026-12-10/2', b);
      assert.equal(await left.publish(scope, '2026-12-10/1', a, batch(a)), false);
      assert.equal(await right.publish(scope, '2026-12-10/2', b, batch(b)), true);
      await Promise.all([
        left.consume(scope, b, 'c1'),
        right.consume(scope, b, 'c2'),
        left.consume(scope, b, 'c1')
      ]);
      assert.deepEqual((await right.read(scope))[0].consumed.sort(), ['c1', 'c2']);
      assert.equal(await right.consume(other, b, 'c1'), false);
      assert.deepEqual(await right.read(other), []);
      assert.equal(await left.consume(scope, a, 'c30'), false);
      await left.claim(scope, '2026-12-11/1', c);
      assert.equal(await right.publish(scope, '2026-12-11/1', c, batch(c)), true);
      assert.deepEqual(
        (await left.read(scope)).map((b) => b.batchId),
        [c, b]
      );
      assert.equal(await right.consume(scope, a, 'c1'), false);
      const fresh = new pg.Client({ connectionString: url });
      await fresh.connect();
      try {
        assert.deepEqual(
          (await createPgRecommendationStore(fresh).read(scope)).map((b) => b.batchId),
          [c, b]
        );
      } finally {
        await fresh.end();
      }
    } finally {
      await Promise.all([first.end(), second.end()]);
    }
  }
);

async function verifyGuard(first, second) {
  const snapshot = await first.scheduleSnapshot();
  assert.deepEqual(snapshot.schedules, []);
  const guard = { expectedHash: snapshot.scheduleSetHash };
  const inputs = ['a', 'b'].map((id) => ({
    requestId: 'w' + id.repeat(24),
    question: 'Synthetic follow-up ' + id,
    enabled: true,
    localTime: '10:00'
  }));
  const outcomes = await Promise.allSettled(
    [first, second].map(async (writer, i) => writer.save(inputs[i], undefined, {}, guard))
  );
  const winner = outcomes.findIndex((o) => o.status === 'fulfilled');
  assert.notEqual(winner, -1);
  assert.equal(outcomes[1 - winner].status, 'rejected');
  assert.equal(outcomes[1 - winner].reason.code, 'HOME_SCHEDULE_RECOMMENDATION_STALE');
  const saved = inputs[winner];
  assert.deepEqual(
    (await second.list()).map((row) => row.id),
    [saved.requestId]
  );
  // A lost response is replayable, but cannot be changed even if the batch has expired.
  const retry = (value) => second.save(value, undefined, {}, { expectedHash: null });
  assert.equal((await retry(saved)).id, saved.requestId);
  await assert.rejects(async () => retry({ ...saved, localTime: '09:00' }), {
    code: 'GUI_DAILY_ID_CONFLICT'
  });
  await assert.rejects(async () => retry(inputs[1 - winner]), {
    code: 'HOME_SCHEDULE_RECOMMENDATION_STALE'
  });
  // A normal edit invalidates a still-current selection; ordinary saves remain available.
  const current = (await first.scheduleSnapshot()).scheduleSetHash;
  await second.save(
    { question: saved.question, enabled: false, localTime: saved.localTime },
    saved.requestId
  );
  await assert.rejects(
    async () => first.save(inputs[1 - winner], undefined, {}, { expectedHash: current }),
    { code: 'HOME_SCHEDULE_RECOMMENDATION_STALE' }
  );
  await first.save(inputs[1 - winner]);
  assert.equal((await second.list()).length, 2);
}

async function verifySnapshot(first, second) {
  // Capture the v1.2.2 fingerprint through both real writers. A dynamically
  // recomputed expectation would miss accidental changes to the wire format.
  const a = 'w' + 'a'.repeat(24),
    b = 'w' + 'b'.repeat(24);
  const morning = { question: '早报：折溢价？', enabled: true, localTime: '08:30' };
  const evening = { question: 'Example B', enabled: false, localTime: '18:15' };
  await first.save({ ...evening, requestId: b });
  await second.save({ ...morning, question: 'Original', requestId: a });
  await first.save(morning, a);
  const expected = {
    schedules: [
      {
        id: a,
        question: morning.question,
        localTime: morning.localTime,
        enabled: true,
        revision: 2
      },
      {
        id: b,
        question: evening.question,
        localTime: evening.localTime,
        enabled: false,
        revision: 1
      }
    ],
    scheduleSetHash: 'c054ca1bef2eaff738e6fbd497ebfca70354303f5da74cdbe9da814c73235be2'
  };
  assert.deepEqual(await second.scheduleSnapshot(), expected);
  await second.save({ ...morning, emailEnabled: true }, a);
  assert.deepEqual(await first.scheduleSnapshot(), expected);
  // An edit back to the original text must not revive a stale selection.
  await second.save({ ...morning, question: 'Changed' }, a);
  await second.save(morning, a);
  await assert.rejects(
    async () =>
      first.save(
        { ...morning, requestId: 'w' + 'c'.repeat(24) },
        undefined,
        {},
        { expectedHash: expected.scheduleSetHash }
      ),
    { code: 'HOME_SCHEDULE_RECOMMENDATION_STALE' }
  );
  assert.equal((await first.list()).length, 2);
}

for (const kind of ['sqlite', 'postgres']) {
  const isPg = kind === 'postgres';
  for (const [name, verify] of [
    ['racing Home actions check schedule revisions inside the daily writer lock', verifyGuard],
    ['Daily Watch preserves the @2 projection and rejects stale revisions', verifySnapshot]
  ])
    test(
      kind + ': ' + name,
      {
        skip: isPg && !url && 'use scripts/acceptance/home-recommendations-postgres.sh',
        timeout: 15000
      },
      async (t) => {
        await mkdir('test-output', { recursive: true });
        const project = await mkdtemp(resolve('test-output/home-watch-'));
        const db = { workspace: randomUUID(), connectionString: url };
        const open = (fresh) =>
          isPg ? openPostgresDailyWatch(project, db, fresh) : openGuiDailyWatch(project);
        const handles = [];
        t.after(async () => {
          for (const handle of handles) handle.close();
          await rm(project, { recursive: true, force: true });
        });
        handles.push(await open(true));
        handles.push(await open(false));
        await verify(...handles);
      }
    );
}

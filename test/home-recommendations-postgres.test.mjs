import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { createPgRecommendationStore } from '../src/home-recommendations/postgres.mts';

const url = process.env.OPEN_ETF_HOME_TEST_PG_URL;
// Only the explicit harness database is eligible. Never accept a platform/production DSN.
test(
  'real PostgreSQL: independent clients claim once, fence late results, retain two batches, and consume without lost updates',
  { skip: !url && 'use scripts/acceptance/home-recommendations-postgres.sh', timeout: 15000 },
  async () => {
    const dsn = new URL(url);
    assert.equal(dsn.hostname, '127.0.0.1');
    assert.match(dsn.pathname, /^\/home_rec_[0-9a-f]{12}$/);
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

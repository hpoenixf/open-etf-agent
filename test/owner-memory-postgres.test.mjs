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

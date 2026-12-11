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

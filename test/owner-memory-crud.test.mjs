import test from 'node:test';
import assert from 'node:assert/strict';
import { createOwnerMemoryStore } from '../src/owner-memory/pg.mjs';
import { createOwnerMemoryHandler } from '../src/owner-memory/http.mjs';

const origin = 'https://memory.example';
const base = origin + '/api/owner/memories';
const owner = { role: 'owner', workspaceId: 'fixture-owner-a' };
const foreign = { role: 'owner', workspaceId: 'fixture-owner-b' };

function fixture() {
  let releaseEmbedding;
  let waiting;
  const seen = [],
    queries = [],
    rows = new Map(),
    versions = [];
  const key = (w, id) => w + '/' + id;
  const copy = (r) => (r ? structuredClone(r) : null);
  const owned = (w, id) => rows.get(key(w, id));
  const fresh = (w, id) => {
    const r = owned(w, id);
    return r && !r.deleted ? r : null;
  };
  const addRevision = (w, r, operation) => versions.push({ ...copy(r), w, operation });
  const lookup = (w) =>
    [...rows].flatMap(([k, r]) => (k.startsWith(w + '/') && !r.deleted ? [copy(r)] : []));
  const none = { rows: [] };
  const db = {
    async query(sql, values) {
      queries.push(sql);
      const [w, id, version, body, vector, space, enabled, operation] = values;
      if (sql.includes('INSERT INTO owner_memory_records')) {
        const r = {
          id,
          body: version,
          source: JSON.parse(space),
          enabled,
          version: 1,
          embedding: body,
          embeddingSpace: vector
        };
        rows.set(key(w, id), r);
        addRevision(w, r, 'created');
        return { rows: [copy(r)] };
      }
      if (sql.includes('SET body=COALESCE')) {
        const r = fresh(w, id);
        if (!r || r.version !== version) return none;
        Object.assign(r, {
          body: body ?? r.body,
          embedding: vector ?? r.embedding,
          embeddingSpace: space ?? r.embeddingSpace,
          enabled,
          version: version + 1
        });
        addRevision(w, r, operation);
        return { rows: [copy(r)] };
      }
      if (sql.includes('SET body=NULL')) {
        const r = fresh(w, id);
        if (!r || r.version !== version) return none;
        Object.assign(r, {
          body: null,
          source: null,
          embedding: null,
          embeddingSpace: null,
          enabled: false,
          version: version + 1,
          deleted: true
        });
        for (const prior of versions)
          if (prior.w === w && prior.id === id)
            Object.assign(prior, { body: null, source: null, embedding: null });
        addRevision(w, r, 'deleted');
        return { rows: [{ id }] };
      }
      if (sql.includes('FROM owner_memory_revisions r')) {
        return {
          rows: fresh(w, id)
            ? versions
                .filter((r) => r.w === w && r.id === id)
                .reverse()
                .map(copy)
            : []
        };
      }
      if (sql.includes('id=ANY')) {
        assert.match(sql, /enabled IS TRUE/);
        return {
          rows: lookup(w).filter(
            (r) => id.includes(r.id) && r.enabled && r.embeddingSpace === version
          )
        };
      }
      if (sql.includes('embedding <=>')) {
        assert.match(sql, /enabled IS TRUE/);
        return { rows: lookup(w).filter((r) => r.enabled && r.embeddingSpace === body) };
      }
      if (sql.includes('id=$2')) return { rows: fresh(w, id) ? [copy(fresh(w, id))] : [] };
      if (sql.includes('ORDER BY updated_at')) return { rows: lookup(w) };
      assert.fail(sql);
    }
  };
  const store = createOwnerMemoryStore({
    db,
    dimensions: 2,
    embeddingSpace: 'synthetic',
    async embed(body, kind) {
      seen.push([body, kind]);
      if (body === 'blocked edit')
        await new Promise((resolve) => {
          releaseEmbedding = resolve;
          waiting?.();
        });
      return [1, body.length / 100];
    }
  });
  const route = (session) =>
    createOwnerMemoryHandler({ trustedOrigin: origin, resolveSession: async () => session, store });
  const req = (
    handler,
    path = '',
    method = 'GET',
    body,
    headers = { origin, 'content-type': 'application/json' }
  ) =>
    handler(
      new Request(base + path, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      })
    );
  return {
    store,
    seen,
    queries,
    rows,
    versions,
    route,
    req,
    awaitEmbedding: () =>
      new Promise((resolve) => {
        waiting = resolve;
      }),
    releaseEmbedding: () => releaseEmbedding()
  };
}

test('owner management: create, configure single record, edit, history, and delete; another owner cannot inspect or change it', async () => {
  const f = fixture(),
    mine = f.route(owner),
    theirs = f.route(foreign);
  const create = (body, enabled) => f.req(mine, '', 'POST', { body, enabled });
  const c = await create('quote official sources', true);
  assert.equal(c.status, 201);
  assert.equal(c.headers.get('cache-control'), 'private, no-store');
  const a = await c.json(),
    b = await (await create('keep headings short')).json();
  assert.equal(a.version, 1);
  assert.equal(a.enabled, true);
  for (const path of ['', '/source', '/revisions'])
    assert.equal((await f.req(theirs, '/' + a.id + path)).status, 404);
  assert.equal(
    (await f.req(theirs, '/' + a.id, 'PATCH', { version: 1, enabled: false })).status,
    409
  );
  assert.deepEqual(await (await f.req(theirs)).json(), { memories: [] });
  const off = await (await f.req(mine, '/' + a.id, 'PATCH', { version: 1, enabled: false })).json();
  assert.equal(off.enabled, false);
  assert.equal(off.version, 2);
  assert.equal(f.seen.length, 2);
  assert.equal(
    (await (await f.req(mine)).json()).memories.find((r) => r.id === a.id).enabled,
    false
  );
  assert.equal((await (await f.req(mine, '/' + b.id)).json()).enabled, true);
  assert.equal(
    (await f.req(mine, '/' + a.id, 'PATCH', { version: 1, body: 'stale attempt' })).status,
    409
  );
  assert.equal(f.seen.length, 2);
  const edited = await (
    await f.req(mine, '/' + a.id, 'PATCH', { version: 2, body: 'revised format' })
  ).json();
  assert.equal(edited.version, 3);
  assert.equal(edited.enabled, false);
  assert.deepEqual(
    f.seen.map(([text]) => text),
    ['quote official sources', 'keep headings short', 'revised format']
  );
  const historical = (await (await f.req(mine, '/' + a.id + '/revisions')).json()).revisions;
  assert.deepEqual(
    historical.map((r) => [r.operation, r.enabled]),
    [
      ['updated', false],
      ['configured', false],
      ['created', true]
    ]
  );
  assert.deepEqual((await (await f.req(mine, '/' + a.id + '/source')).json()).source, a.source);
  assert.deepEqual(
    (await f.store.recall(owner.workspaceId, 'format')).map((r) => r.id),
    [b.id]
  );
  const enable = await (
    await f.req(mine, '/' + a.id, 'PATCH', { version: 3, enabled: true })
  ).json();
  assert.equal(enable.version, 4);
  assert.equal(enable.enabled, true);
  assert.deepEqual(
    (await f.store.recall(owner.workspaceId, 'format')).map((r) => r.id).sort(),
    [a.id, b.id].sort()
  );
  const d = await f.req(mine, '/' + a.id, 'DELETE', { version: 4 });
  assert.equal(d.status, 204);
  for (const path of ['', '/source', '/revisions'])
    assert.equal((await f.req(mine, '/' + a.id + path)).status, 404);
  assert.equal(
    f.versions
      .filter((r) => r.id === a.id)
      .every((r) => r.body === null && r.source === null && r.embedding === null),
    true
  );
});

test('claims seeded by earlier recall are invalid on disable, re-enable never retroactively restores a saved revision', async () => {
  const f = fixture(),
    session = owner.workspaceId;
  const old = await f.store.create(session, 'fixture preference');
  const on = await f.store.revalidate(session, [old]);
  assert.equal(on.length, 1);
  const off = await f.store.configure(session, old.id, old.version, false);
  assert.deepEqual(await f.store.revalidate(session, [old, off]), []);
  const current = await f.store.configure(session, old.id, off.version, true);
  assert.deepEqual(await f.store.revalidate(session, [old]), []);
  assert.equal((await f.store.revalidate(session, [current]))[0].body, old.body);
  const noOp = await f.store.edit(session, old.id, current.version, {
    enabled: true,
    body: old.body
  });
  assert.equal(noOp.version, current.version);
  assert.deepEqual(f.seen, [[old.body, 'document']]);
});

test('late embedding cannot recreate deleted/superseded record', async () => {
  for (const disable of [false, true]) {
    const f = fixture(),
      w = owner.workspaceId,
      old = await f.store.create(w, 'fixture preference');
    const started = f.awaitEmbedding();
    const pending = f.store.update(w, old.id, old.version, 'blocked edit');
    await started;
    if (disable)
      assert.equal((await f.store.configure(w, old.id, old.version, false)).enabled, false);
    else assert.equal(await f.store.remove(w, old.id, old.version), true);
    f.releaseEmbedding();
    assert.equal(await pending, null);
    assert.deepEqual(await f.store.revalidate(w, [old]), []);
    assert.equal(
      f.versions.some((x) => x.body === 'blocked edit'),
      false
    );
  }
});
test('visitor, cross-origin, spoofed identity, malformed version or mode never change the store', async () => {
  const f = fixture(),
    mine = f.route(owner),
    guest = f.route({ ...owner, role: 'guest' });
  assert.equal((await f.req(guest)).status, 404);
  assert.equal(f.queries.length, 0);
  assert.equal(
    (
      await f.req(
        mine,
        '',
        'POST',
        { body: 'data' },
        { origin: 'https://bad.invalid', 'content-type': 'application/json' }
      )
    ).status,
    403
  );
  assert.equal(
    (await f.req(mine, '', 'POST', { body: 'data' }, { 'content-type': 'application/json' }))
      .status,
    403
  );
  assert.equal(
    (await f.req(mine, '', 'GET', undefined, { 'sec-fetch-site': 'cross-site' })).status,
    403
  );
  for (const obj of [
    { body: 'data', workspaceId: 'attacker' },
    { body: 'data', source: { kind: 'conversation' } },
    { body: 'data', enabled: 'true' },
    { body: 'x'.repeat(8193) }
  ]) {
    assert.equal((await f.req(mine, '', 'POST', obj)).status, 400);
  }
  assert.equal(f.queries.length, 0);
  assert.equal(f.seen.length, 0);
  const a = await f.store.create(owner.workspaceId, 'keep it brief', { enabled: false });
  assert.equal(a.enabled, false);
  for (const obj of [
    { version: 1 },
    { version: '1', enabled: true },
    { version: 1, enabled: null },
    { version: 1, enabled: true, owner: 'a' },
    { version: 1, body: null }
  ]) {
    assert.equal((await f.req(mine, '/' + a.id, 'PATCH', obj)).status, 400);
  }
  assert.equal((await f.store.get(owner.workspaceId, a.id)).enabled, false);
});

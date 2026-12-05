import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { admissionTransitionStatement } from '../src/admission-transition.mjs';
import { runPostgresDispatchProof, withPostgresRuntimeScope } from '../src/postgres-async-transaction.mjs';

const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const realDatabase = { skip: !connectionString && 'requires a disposable PostgreSQL runtime role', timeout: 20000 };
const scopeId = () => randomBytes(32).toString('hex');
const insert = (tx, profile) => tx.query("INSERT INTO owner_bindings(kind, profile_version) VALUES ('session', $1)", [profile]);
const rows = async (tx) => (await tx.query('SELECT scope, profile_version FROM owner_bindings ORDER BY scope')).rows;

test('PostgreSQL scope B commits while scope A is waiting on a real lock in the same Node process', realDatabase, async () => {
  const a = scopeId();
  const b = scopeId();
  const blocker = new pg.Client({ connectionString, connectionTimeoutMillis: 5000 });
  const observer = new pg.Client({ connectionString, connectionTimeoutMillis: 5000 });
  await blocker.connect();
  let waitingWrite;
  try {
    await observer.connect();
    const [{ pid: blockerPid }] = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows;
    await blocker.query('BEGIN');
    const aKey = Buffer.from(a.slice(0, 16), 'hex').readBigInt64BE().toString();
    await blocker.query('SELECT pg_advisory_xact_lock($1::bigint)', [aKey]);
    waitingWrite = withPostgresRuntimeScope(connectionString, { scope: a }, tx => insert(tx, 2))
      .then(() => ({}), error => ({ error }));
    async function separateScopeIsBlocked() {
      const waiting = await observer.query(`SELECT EXISTS (
        SELECT 1 FROM pg_stat_activity w
        WHERE $1::integer = ANY(pg_blocking_pids(w.pid))
      ) AS value`, [blockerPid]);
      return waiting.rows[0].value;
    }
    const until = Date.now() + 3000;
    let observed = await separateScopeIsBlocked();
    while (!observed && Date.now() < until) {
      await delay(15);
      observed = await separateScopeIsBlocked();
    }
    assert.equal(observed, true, 'the first connection is blocked in PostgreSQL, not merely queued in JavaScript');
    const second = await withPostgresRuntimeScope(connectionString, { scope: b }, async tx => {
      await insert(tx, 3);
      return rows(tx);
    });
    assert.deepEqual(second, [{ scope: b, profile_version: 3 }]);
    assert.equal(await separateScopeIsBlocked(), true, 'B committed before A was released');
    assert.deepEqual(await withPostgresRuntimeScope(connectionString, { scope: b, readOnly: true }, rows), second);
  } finally {
    try { await blocker.query('ROLLBACK'); }
    finally { await Promise.all([blocker.end(), observer.end()]); }
  }
  assert.deepEqual(await waitingWrite, {});
  assert.deepEqual(await withPostgresRuntimeScope(connectionString, { scope: a, readOnly: true }, rows),
    [{ scope: a, profile_version: 2 }]);
});

test('an aborted async scope leaves no committed binding on a fresh connection', realDatabase, async () => {
  const scope = scopeId();
  await assert.rejects(withPostgresRuntimeScope(connectionString, { scope }, async tx => {
    await insert(tx, 2);
    throw new Error('fixture rollback');
  }), { message: 'fixture rollback' });
  assert.deepEqual(await withPostgresRuntimeScope(connectionString, { scope, readOnly: true }, rows), []);
});

test('paired async proof uses the existing ticket update; rollback and a stale fence leave the admitted ticket unchanged',
  realDatabase, async () => {
    const session = { workspace: scopeId(), namespace: 'runs', connectionString };
    const admission = { ...session, namespace: 'route' };
    const scopeFor = (binding, kind) => createHash('sha256')
      .update(JSON.stringify([binding.workspace, kind, binding.namespace])).digest('hex');
    const sessionScope = scopeFor(session, 'session');
    const routeScope = scopeFor(admission, 'admission');
    const ticket = scopeId();
    const now = Date.now();

    await withPostgresRuntimeScope(connectionString, { scope: sessionScope }, tx => insert(tx, 2));
    await withPostgresRuntimeScope(connectionString, { scope: routeScope }, async tx => {
      await tx.query("INSERT INTO owner_bindings(kind, profile_version) VALUES ('admission', 1)");
      await tx.query(`INSERT INTO requests
        (request_id, reservation_id, root_id, run_id, model_ordinal, round, input_hash, owner, fence,
          deadline_at, state, created_at, updated_at)
        VALUES ($1, $2, 'synthetic-root', 'synthetic-run', 1, 1, $3, 'fixture-owner', 7, $4, 'admitted', $5, $5)`,
      [ticket, 'fixture-reservation', 'b'.repeat(64), now + 30000, now]);
    });

    const client = new pg.Client({ connectionString });
    await client.connect();
    try {
      await client.query('SET search_path TO pg_catalog, open_etf_runtime');
      const read = async tx => {
        assert.deepEqual(await rows(tx), [{ scope: sessionScope, profile_version: 2 }]);
        assert.equal((await tx.query('SELECT request_id FROM requests')).rowCount, 0);
        return { owner: 'fixture-owner', fence: 7, reservationId: 'fixture-reservation' };
      };
      const apply = async (tx, proof, patch = {}) => {
        const at = Date.now();
        const { sql, params } = admissionTransitionStatement({
          requestId: ticket, from: 'admitted', to: 'dispatched',
          updatedAt: at, deadlineCutoff: at, ...proof, ...patch
        });
        return (await tx.query(sql, params)).rowCount;
      };
      const state = () => withPostgresRuntimeScope(connectionString, { scope: routeScope, readOnly: true },
        async tx => (await tx.query('SELECT state FROM requests WHERE request_id=$1', [ticket])).rows[0]?.state);

      await assert.rejects(runPostgresDispatchProof(client, session, admission, read, async (tx, proof) => {
        assert.equal(await apply(tx, proof), 1);
        throw new Error('fixture interrupted before commit');
      }), { message: 'fixture interrupted before commit' });
      assert.equal(await state(), 'admitted');
      assert.equal(await runPostgresDispatchProof(client, session, admission, read,
        (tx, proof) => apply(tx, proof, { fence: 6 })), 0);
      assert.equal(await state(), 'admitted');
      assert.equal(await runPostgresDispatchProof(client, session, admission, read,
        (tx, proof) => apply(tx, proof)), 1);
      assert.equal(await state(), 'dispatched');
      assert.equal(await runPostgresDispatchProof(client, session, admission, read,
        (tx, proof) => apply(tx, proof)), 0, 'the same admitted ticket cannot transition twice');
    } finally { await client.end(); }
  });

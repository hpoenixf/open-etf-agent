import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { withPostgresRuntimeScope } from '../src/postgres-async-transaction.mjs';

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

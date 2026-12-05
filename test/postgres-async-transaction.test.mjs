import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';
import { runPostgresScopeTransaction } from '../src/postgres-async-transaction.mjs';

const scope = 'a'.repeat(64);
const valid = { scope };
const result = { rows: [{ value: 1 }], rowCount: 1 };
function harness(override = () => result) {
  const calls = [];
  return { calls, client: { async query(sql, params) { calls.push([sql, params]); return override(sql); } } };
}
const statements = h => h.calls.map(([sql]) => sql);

test('scopes read-only operations to the transaction, without taking a write lock', async () => {
  const h = harness();
  let query;
  assert.equal(await runPostgresScopeTransaction(h.client, { scope, readOnly: true }, async (tx) => {
    query = tx.query;
    return (await query('SELECT value')).rows[0].value;
  }), 1);
  assert.deepEqual(h.calls, [
    ['BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY', []],
    ["SELECT set_config('open_etf_runtime.scope', $1, true)", [scope]],
    ['SELECT value', []], ['COMMIT', []]
  ]);
  assert.throws(() => query('SELECT value'), { code: 'POSTGRES_OWNER_CLOSED' });
});

test('an independent transaction completes while an async write scope waits for its lock', async () => {
  let unlock, entered;
  const acquired = new Promise(resolve => { entered = resolve; });
  const blocked = harness(sql => sql.includes('pg_advisory_xact_lock') ?
    new Promise(resolve => { unlock = resolve; entered(); }) : result);
  const first = runPostgresScopeTransaction(blocked.client, valid, tx => tx.query('UPDATE owned'));
  await acquired;
  const other = harness();
  try {
    await runPostgresScopeTransaction(other.client, { scope: 'b'.repeat(64) }, tx => tx.query('UPDATE owned'));
    assert.equal(statements(other).at(-1), 'COMMIT');
    assert.doesNotMatch(statements(blocked).join(' '), /UPDATE|COMMIT/);
  } finally { unlock(); }
  await first;
  assert.equal(statements(blocked).at(-1), 'COMMIT');
});

test('lost COMMIT acknowledgement is redacted, with no rollback or replay', async () => {
  const h = harness(sql => {
    if (sql === 'COMMIT') throw Object.assign(Error('private payload'), { code: 'EPIPE' });
    return result;
  });
  await assert.rejects(runPostgresScopeTransaction(h.client, valid, tx => tx.query('INSERT INTO owned')),
    { code: 'POSTGRES_ACK_UNKNOWN', message: 'POSTGRES_ACK_UNKNOWN' });
  assert.equal(statements(h).filter(sql => sql === 'COMMIT').length, 1);
  assert.equal(statements(h).at(-1), 'COMMIT');
});

test('a swallowed SQL error still rolls back the transaction', async () => {
  const h = harness(sql => {
    if (sql === 'UPDATE owned') throw Object.assign(new pg.DatabaseError('private detail', 0, 'error'), { code: '23505' });
    return result;
  });
  await assert.rejects(runPostgresScopeTransaction(h.client, valid, async tx => {
    await tx.query('UPDATE owned').catch(() => {});
    return result;
  }), { code: 'POSTGRES_SQL_23505', message: 'POSTGRES_SQL_23505' });
  assert.equal(statements(h).at(-1), 'ROLLBACK');
});

test('an in-flight query may not survive the transaction callback', async () => {
  const h = harness(sql => sql === 'UPDATE owned' ?
    new Promise(resolve => setImmediate(() => resolve(result))) : result);
  await assert.rejects(runPostgresScopeTransaction(h.client, valid, tx => {
    void tx.query('UPDATE owned');
  }), { code: 'POSTGRES_TRANSACTION_QUERY_NOT_AWAITED' });
  assert.equal(statements(h).at(-1), 'ROLLBACK');
});

test('invalid scope does not reach the connection', async () => {
  const h = harness();
  await assert.rejects(runPostgresScopeTransaction(h.client, { scope: 'x' }, () => {}),
    { code: 'POSTGRES_CONFIG' });
  assert.deepEqual(h.calls, []);
});

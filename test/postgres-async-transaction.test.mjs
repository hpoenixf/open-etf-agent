import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';
import {
  cancelSessionRootAsync,
  cancelSessionRootSync,
  cancelSessionRunAsync,
  cancelSessionRunSync
} from '../src/session-cancellation.mjs';
import {
  runPostgresScopeTransaction,
  runPostgresDispatchProof,
  withPostgresDispatchProof,
  withPostgresDispatchSessionTurn
} from '../src/postgres-async-transaction.mjs';

import { postgresOwnerScope, postgresScopeLockKey } from '../src/postgres-owner-scope.mjs';

const scope = 'a'.repeat(64);
const valid = { scope };
const result = { rows: [{ value: 1 }], rowCount: 1 };
function harness(override = () => result) {
  const calls = [];
  return {
    calls,
    client: {
      async query(sql, params) {
        calls.push([sql, params]);
        return override(sql);
      }
    }
  };
}
const statements = (h) => h.calls.map(([sql]) => sql);

test('scopes read-only operations to the transaction, without taking a write lock', async () => {
  const h = harness();
  let query;
  assert.equal(
    await runPostgresScopeTransaction(h.client, { scope, readOnly: true }, async (tx) => {
      query = tx.query;
      return (await query('SELECT value')).rows[0].value;
    }),
    1
  );
  assert.deepEqual(h.calls, [
    ['BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY', []],
    ["SELECT set_config('open_etf_runtime.scope', $1, true)", [scope]],
    ['SELECT value', []],
    ['COMMIT', []]
  ]);
  assert.throws(() => query('SELECT value'), { code: 'POSTGRES_OWNER_CLOSED' });
});

test('an independent transaction completes while an async write scope waits for its lock', async () => {
  let unlock, entered;
  const acquired = new Promise((resolve) => {
    entered = resolve;
  });
  const blocked = harness((sql) =>
    sql.includes('pg_advisory_xact_lock')
      ? new Promise((resolve) => {
          unlock = resolve;
          entered();
        })
      : result
  );
  const first = runPostgresScopeTransaction(blocked.client, valid, (tx) =>
    tx.query('UPDATE owned')
  );
  await acquired;
  const other = harness();
  try {
    await runPostgresScopeTransaction(other.client, { scope: 'b'.repeat(64) }, (tx) =>
      tx.query('UPDATE owned')
    );
    assert.equal(statements(other).at(-1), 'COMMIT');
    assert.doesNotMatch(statements(blocked).join(' '), /UPDATE|COMMIT/);
  } finally {
    unlock();
  }
  await first;
  assert.equal(statements(blocked).at(-1), 'COMMIT');
});

test('lost COMMIT acknowledgement is redacted, with no rollback or replay', async () => {
  const h = harness((sql) => {
    if (sql === 'COMMIT') throw Object.assign(Error('private payload'), { code: 'EPIPE' });
    return result;
  });
  await assert.rejects(
    runPostgresScopeTransaction(h.client, valid, (tx) => tx.query('INSERT INTO owned')),
    { code: 'POSTGRES_ACK_UNKNOWN', message: 'POSTGRES_ACK_UNKNOWN' }
  );
  assert.equal(statements(h).filter((sql) => sql === 'COMMIT').length, 1);
  assert.equal(statements(h).at(-1), 'COMMIT');
});

test('a swallowed SQL error still rolls back the transaction', async () => {
  const h = harness((sql) => {
    if (sql === 'UPDATE owned')
      throw Object.assign(new pg.DatabaseError('private detail', 0, 'error'), { code: '23505' });
    return result;
  });
  await assert.rejects(
    runPostgresScopeTransaction(h.client, valid, async (tx) => {
      await tx.query('UPDATE owned').catch(() => {});
      return result;
    }),
    { code: 'POSTGRES_SQL_23505', message: 'POSTGRES_SQL_23505' }
  );
  assert.equal(statements(h).at(-1), 'ROLLBACK');
});

test('an in-flight query may not survive the transaction callback', async () => {
  const h = harness((sql) =>
    sql === 'UPDATE owned' ? new Promise((resolve) => setImmediate(() => resolve(result))) : result
  );
  await assert.rejects(
    runPostgresScopeTransaction(h.client, valid, (tx) => {
      void tx.query('UPDATE owned');
    }),
    { code: 'POSTGRES_TRANSACTION_QUERY_NOT_AWAITED' }
  );
  assert.equal(statements(h).at(-1), 'ROLLBACK');
});

test('invalid scope does not reach the connection', async () => {
  const h = harness();
  await assert.rejects(
    runPostgresScopeTransaction(h.client, { scope: 'x' }, () => {}),
    { code: 'POSTGRES_CONFIG' }
  );
  assert.deepEqual(h.calls, []);
});

const sessionBinding = {
  workspace: 'synthetic-workspace',
  namespace: 'runs',
  connectionString: 'synthetic-binding'
};
const admissionBinding = { ...sessionBinding, namespace: 'route' };

test('the dispatch proof holds Session then Admission in one transaction with sealed scope views', async () => {
  const h = harness();
  let sessionView;
  let admissionView;
  const output = await runPostgresDispatchProof(
    h.client,
    sessionBinding,
    admissionBinding,
    async (scope) => {
      sessionView = scope;
      await scope.query('SELECT run');
      return { fence: 7 };
    },
    async (scope, state) => {
      admissionView = scope;
      assert.throws(() => sessionView.query('SELECT run'), { code: 'POSTGRES_OWNER_CLOSED' });
      assert.deepEqual(state, { fence: 7 });
      await scope.query('UPDATE ticket');
      return 'dispatched';
    }
  );
  assert.equal(output, 'dispatched');
  assert.deepEqual(statements(h), [
    'BEGIN',
    "SELECT set_config('open_etf_runtime.scope', $1, true)",
    'SELECT pg_advisory_xact_lock($1::bigint)',
    'SELECT run',
    'SELECT pg_advisory_xact_lock($1::bigint)',
    "SELECT set_config('open_etf_runtime.scope', $1, true)",
    'UPDATE ticket',
    'COMMIT'
  ]);
  assert.notEqual(h.calls[2][1][0], h.calls[4][1][0]);
  assert.notEqual(h.calls[1][1][0], h.calls[5][1][0]);
  assert.throws(() => admissionView.query('UPDATE ticket'), { code: 'POSTGRES_OWNER_CLOSED' });
});

test('a denied Session proof does not enter Admission or commit', async () => {
  const h = harness();
  await assert.rejects(
    runPostgresDispatchProof(
      h.client,
      sessionBinding,
      admissionBinding,
      () => {
        throw new Error('fixture stale fence');
      },
      () => assert.fail('admission must not be called')
    ),
    { message: 'fixture stale fence' }
  );
  assert.equal(statements(h).filter((sql) => sql.includes('pg_advisory_xact_lock')).length, 1);
  assert.equal(statements(h).at(-1), 'ROLLBACK');
});

test('a dispatch proof never opens a transaction across workspaces or connection bindings', async () => {
  const h = harness();
  for (const invalid of [{ workspace: 'unrelated' }, { connectionString: 'different-binding' }]) {
    await assert.rejects(
      runPostgresDispatchProof(
        h.client,
        sessionBinding,
        { ...admissionBinding, ...invalid },
        () => assert.fail(),
        () => assert.fail()
      ),
      { code: 'POSTGRES_SCOPE_MISMATCH' }
    );
  }
  assert.deepEqual(h.calls, []);
});

test('sync and async cancellation share the same ordered statements and preserve already terminal runs', async () => {
  const reads = [
    { status: 'active' },
    [
      { run_id: 'parent', snapshot: 'p' },
      { run_id: 'child', snapshot: 'c' }
    ]
  ];
  const sync = [];
  const async = [];
  const db = Object.fromEntries(
    ['row', 'rows', 'change'].map((method) => [
      method,
      (sql, ...params) => {
        sync.push([sql, params]);
        return reads[sync.length - 1];
      }
    ])
  );
  const transaction = {
    async query(sql, params) {
      async.push([sql, params]);
      return { rows: async.length === 1 ? [reads[0]] : reads[1], rowCount: 1 };
    }
  };
  const checkpoint = (value) => value + '-cancelled';
  cancelSessionRootSync(db, 'root', checkpoint);
  await cancelSessionRootAsync(transaction, 'root', checkpoint);
  assert.deepEqual(sync, async);
  assert.match(async[1][0], /status='active'/);
  assert.deepEqual(
    async.slice(2).map(([, params]) => params),
    [['p-cancelled', 'parent'], ['c-cancelled', 'child'], ['root']]
  );
  let calls = 0;
  await cancelSessionRootAsync(
    {
      async query() {
        calls++;
        return { rows: [{ status: 'completed' }] };
      }
    },
    'root',
    checkpoint
  );
  assert.equal(calls, 1);
});

test('the qualified paired entry rejects different database bindings before any connection', () => {
  const session = { workspace: 'workspace', namespace: 'runs', connectionString: 'not-a-dsn' };
  const route = { ...session, namespace: 'route', connectionString: 'different-dsn' };
  const forbidden = () => assert.fail('must not invoke a callback for mismatched bindings');
  assert.throws(() => withPostgresDispatchProof(session, route, forbidden, forbidden), {
    code: 'POSTGRES_SCOPE_MISMATCH'
  });
});

test('full run cancellation selects a child, settles its root, then rereads the same child', async () => {
  const runId = 'child/derived';
  const initial = { run_id: runId, root_id: 'parent', status: 'active' };
  const settled = { ...initial, status: 'cancelled', owner: null };
  const operations = [
    [initial],
    [{ status: 'active' }],
    [
      { run_id: 'parent', snapshot: 'parent-bytes' },
      { run_id: runId, snapshot: 'child-bytes' }
    ],
    [],
    [],
    [],
    [settled]
  ];
  const valid = (value) => value === runId;
  const encode = (bytes) => bytes + ':cancelled';
  const asyncCalls = [],
    syncCalls = [];
  const transaction = {
    async query(sql, params) {
      asyncCalls.push([sql, params]);
      return { rows: operations[asyncCalls.length - 1], rowCount: 1 };
    }
  };
  const db = Object.fromEntries(
    ['row', 'rows', 'change'].map((method) => [
      method,
      (sql, ...params) => {
        syncCalls.push([sql, params]);
        const rows = operations[syncCalls.length - 1];
        return method === 'row' ? rows[0] : method === 'rows' ? rows : 1;
      }
    ])
  );
  assert.deepEqual(cancelSessionRunSync(db, runId, encode, valid), settled);
  assert.deepEqual(await cancelSessionRunAsync(transaction, runId, encode, valid), settled);
  assert.deepEqual(syncCalls, asyncCalls);
  assert.deepEqual(
    asyncCalls.map((call) => call[1]),
    [
      [runId],
      ['parent'],
      ['parent'],
      ['parent-bytes:cancelled', 'parent'],
      ['child-bytes:cancelled', runId],
      ['parent'],
      [runId]
    ]
  );
  await assert.rejects(
    cancelSessionRunAsync({ query: () => assert.fail() }, 'invalid', encode, valid),
    { code: 'INVALID_RUN_ID' }
  );
  await assert.rejects(
    cancelSessionRunAsync({ query: async () => ({ rows: [] }) }, runId, encode, valid),
    { code: 'UNKNOWN_RUN' }
  );
});

test('owner scope and advisory lock stay compatible with existing persisted rows', async () => {
  const binding = { workspace: 'scope-fixture', namespace: 'r1' };
  const session = postgresOwnerScope(binding, 'session');
  assert.equal(session, '902416cfcaa1ad05927555ba76c75ff98c7a0f5488805892df4c91ad36168589');
  assert.equal(postgresScopeLockKey(session), '-8060292351372710651');
  assert.notEqual(postgresOwnerScope(binding, 'admission'), session);
  assert.notEqual(postgresOwnerScope({ ...binding, namespace: 'r2' }, 'session'), session);
  const h = harness();
  await runPostgresScopeTransaction(h.client, { scope: session }, async () => {});
  assert.deepEqual(h.calls[2], [
    'SELECT pg_advisory_xact_lock($1::bigint)',
    ['-8060292351372710651']
  ]);
});

test('legacy same-Session writers await the native dispatch turn without blocking other owners', async () => {
  const session = {
    connectionString: 'postgresql://fixture/test',
    workspace: 'w',
    namespace: 'run'
  };
  const gate = Promise.withResolvers();
  const events = [];
  const dispatch = withPostgresDispatchSessionTurn(session, async () => {
    events.push('dispatch-started');
    await gate.promise;
    throw new Error('simulated original failure');
  });
  const failure = assert.rejects(dispatch, /simulated original failure/);
  const cancel = withPostgresDispatchSessionTurn({ ...session }, () => events.push('cancel'));
  const renew = withPostgresDispatchSessionTurn({ ...session }, () => events.push('renew'));
  await withPostgresDispatchSessionTurn({ ...session, namespace: 'other' }, () =>
    events.push('independent')
  );
  assert.deepEqual(events, ['dispatch-started', 'independent']);
  gate.resolve();
  await Promise.all([failure, cancel, renew]);
  assert.deepEqual(events, ['dispatch-started', 'independent', 'cancel', 'renew']);
});

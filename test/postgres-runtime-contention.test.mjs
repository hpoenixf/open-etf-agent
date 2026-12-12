import assert from 'node:assert/strict';
import test from 'node:test';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openSession } from '../src/session.mjs';
import { createSharedAdmission } from '../src/admission.mjs';
import { openPostgresRows } from '../src/postgres-rows.mjs';

const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const realDatabase = {
  skip: !connectionString && 'requires a disposable PostgreSQL runtime role',
  timeout: 45000
};

async function fixture(t) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'open-etf-pg-')));
  const workspace = randomUUID();
  const children = [];
  t.after(async () => {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill();
    }
    await rm(directory, { recursive: true, force: true });
  });
  const postgres = (namespace) => ({ connectionString, workspace, namespace });
  function launch(mode, runId) {
    const child = fork(
      new URL('./fixtures/postgres-contention-worker.mjs', import.meta.url),
      [mode, workspace, directory, runId],
      {
        execArgv: [],
        env: { PATH: process.env.PATH, OPEN_ETF_TEST_POSTGRES_URL: connectionString },
        stdio: ['ignore', 'ignore', 'inherit', 'ipc']
      }
    );
    children.push(child);
    const queue = [],
      waiters = [];
    let stopped = false;
    child.on('message', (message) =>
      waiters.length ? waiters.shift()(message) : queue.push(message)
    );
    child.on('exit', () => {
      stopped = true;
      for (const resolve of waiters.splice(0)) resolve('worker exited');
    });
    return {
      next: () =>
        queue.length
          ? Promise.resolve(queue.shift())
          : stopped
            ? Promise.resolve('worker exited')
            : new Promise((resolve) => waiters.push(resolve)),
      proceed: (value = 'continue') => child.send(value)
    };
  }
  return { directory, workspace, postgres, launch };
}

const ready = { schemaVersion: 'runtime-checkpoint@1', phase: 'ready' };
function definition() {
  return {
    question: 'Synthetic shared budget.',
    grantId: 'one-unit',
    bindings: {
      gateway: {
        mode: 'fixture',
        provider: 'local',
        protocol: 'fixture@1',
        model: 'synthetic',
        version: '1'
      },
      plugins: [],
      adapters: []
    },
    limits: { maxRounds: 4, maxTools: 4, timeoutMs: 30000 },
    rootLimits: { model: 1, tool: 1 },
    deadlineAt: Date.now() + 60000,
    config: {}
  };
}

test('distinct PostgreSQL processes compete for the final root debit', realDatabase, async (t) => {
  const f = await fixture(t);
  const store = await openSession({
    directory: f.directory,
    postgres: f.postgres('runs'),
    leaseMs: 30000
  });
  t.after(() => store.close());
  const rootDefinition = definition();
  store.create({
    runId: 'root',
    directory: f.directory,
    definition: rootDefinition,
    snapshot: ready
  });
  const parent = store.claim('root', 'setup');
  store.create({
    runId: 'child',
    parentRunId: 'root',
    parentClaim: { owner: parent.owner, fence: parent.fence },
    directory: f.directory,
    definition: { ...rootDefinition, config: { taskId: 'child' } },
    snapshot: ready
  });
  parent.release();
  const contenders = ['root', 'child'].map((id) => f.launch('budget', id));
  assert.deepEqual(await Promise.all(contenders.map((p) => p.next())), ['ready', 'ready']);
  for (const p of contenders) p.proceed();
  const decisions = await Promise.all(contenders.map((p) => p.next()));
  assert.deepEqual(decisions.sort(), ['ROOT_BUDGET_EXHAUSTED', 'reserved']);
  assert.deepEqual(store.inspect('root').rootUsage, { model: 1, tool: 0 });
});

test(
  'two PostgreSQL-backed workers dispatch in FIFO order with one route slot',
  realDatabase,
  async (t) => {
    const f = await fixture(t);
    const owner = await createSharedAdmission({
      directory: f.directory,
      routeId: 'fixture-route',
      capacity: 1,
      postgres: f.postgres('fixture-route')
    });
    t.after(() => owner.close());
    const first = f.launch('capacity', 'first');
    assert.equal(await first.next(), 'dispatched');
    const second = f.launch('capacity', 'second');
    const until = Date.now() + 15000;
    let pending;
    do {
      pending = await owner.snapshot();
      if (pending.requests.length === 2) break;
      await delay(20);
    } while (Date.now() < until);
    assert.deepEqual(
      pending.requests.map((x) => x.state),
      ['dispatched', 'queued']
    );
    assert.equal(pending.occupied, 1);
    first.proceed();
    assert.equal(await first.next(), 'completed');
    assert.equal(await second.next(), 'dispatched');
    second.proceed();
    assert.equal(await second.next(), 'completed');
    const cold = await createSharedAdmission({
      directory: f.directory,
      routeId: 'fixture-route',
      readOnly: true,
      postgres: f.postgres('fixture-route')
    });
    try {
      const result = await cold.snapshot();
      assert.equal(result.occupied, 0);
      assert.equal(result.requests.length, 2);
      assert.deepEqual(
        result.requests.map((x) => [x.runId, x.state, x.modelOrdinal]),
        [
          ['first', 'completed', 1],
          ['second', 'completed', 1]
        ]
      );
      for (const ticket of result.requests)
        assert.deepEqual(
          await cold.inspectReservation(ticket),
          await cold.inspect(ticket.ticketId)
        );
    } finally {
      cold.close();
    }
    assert.deepEqual(
      (await readdir(f.directory, { recursive: true })).filter((f) => /\.sqlite(?:$|-)/.test(f)),
      []
    );
  }
);

for (const recoveryMode of ['recovery', 'native-recovery']) {
  test(
    `expired owner recovery retains one debit, one stop and one local release across processes (${recoveryMode})`,
    realDatabase,
    async (t) => {
      const f = await fixture(t);
      const owner = await createSharedAdmission({
        directory: f.directory,
        routeId: 'fixture-route',
        capacity: 1,
        postgres: f.postgres('fixture-route')
      });
      t.after(() => owner.close());
      const original = f.launch('capacity', 'abandoned');
      assert.equal(await original.next(), 'dispatched');
      const [ticket] = (await owner.snapshot()).requests;
      const recoveries = ['a', 'b'].map((label) => f.launch(recoveryMode, label));
      assert.deepEqual(await Promise.all(recoveries.map((p) => p.next())), ['ready', 'ready']);
      for (const actor of recoveries) actor.proceed(ticket);
      const outcomes = await Promise.all(recoveries.map((p) => p.next()));
      const winner = outcomes.find((r) => r.operationId);
      assert.ok(winner, JSON.stringify(outcomes));
      for (const result of outcomes) {
        if (result.operationId) assert.deepEqual(result, winner);
        else
          assert.ok(
            ['ADMISSION_STOP_CAS', 'ADMISSION_ACTIVE_OWNER_MISMATCH'].includes(result.code),
            JSON.stringify(outcomes)
          );
      }
      assert.deepEqual([winner.remote, winner.billing], ['unknown', 'unknown']);
      const after = await owner.inspect(ticket.ticketId);
      assert.equal(after.state, 'unknown');
      assert.deepEqual((await owner.snapshot()).requests, [after]);
      assert.equal(after.localRelease.operationId, winner.operationId);
      assert.equal(after.localRelease.refund, false);
      assert.equal(after.localRelease.replay, false);
      assert.equal(after.expiryStop.originalTicketSha256, ticket.ticketSha256);
      assert.equal((await owner.snapshot()).occupied, 0);
      original.proceed(); // Deliver the original response late; there is no second request.
      await original.next();
      const cold = await openSession({
        directory: f.directory,
        postgres: f.postgres('runs'),
        readOnly: true
      });
      try {
        const run = cold.inspect('abandoned');
        assert.equal(run.status, 'cancelled');
        assert.equal(run.rootUsage.model, 1);
        assert.equal((await owner.snapshot()).requests.length, 1);
        assert.deepEqual(await owner.inspect(ticket.ticketId), after);
      } finally {
        cold.close();
      }
    }
  );
}

test(
  'a fresh owner can read after its PostgreSQL connection dies while old handles remain open',
  realDatabase,
  async (t) => {
    const { Client } = await import('pg');
    const f = await fixture(t);
    const binding = f.postgres('reader-reopen');
    const old = await openPostgresRows(binding, { kind: 'session', profileVersion: 2 });
    t.after(() => old.close());
    const pid = old.row('SELECT pg_backend_pid() AS pid').pid;
    const other = new Client({ connectionString });
    await other.connect();
    try {
      // Terminate only this fixture's own backend, using the same low-privilege role.
      assert.equal(
        (await other.query('SELECT pg_terminate_backend($1, 3000) AS stopped', [pid])).rows[0]
          .stopped,
        true
      );
    } finally {
      await other.end();
    }
    assert.throws(
      () => old.row('SELECT 1'),
      (err) => ['POSTGRES_UNAVAILABLE', 'POSTGRES_ACK_UNKNOWN'].includes(err.code)
    );
    const fresh = await openPostgresRows(binding, { kind: 'session', readOnly: true });
    try {
      assert.notEqual(fresh.row('SELECT pg_backend_pid() AS pid').pid, pid);
      assert.equal(fresh.row('SELECT count(*) AS n FROM owner_bindings').n, 1);
      old.close();
      assert.equal(fresh.row('SELECT count(*) AS n FROM owner_bindings').n, 1);
    } finally {
      fresh.close();
    }
  }
);

for (const recoveryMode of ['recovery', 'native-recovery']) {
  test(
    `a failed owner stop rolls back atomically and a failed local release stays occupied until recovery (${recoveryMode})`,
    {
      ...realDatabase,
      skip:
        realDatabase.skip ||
        (!process.env.OPEN_ETF_TEST_POSTGRES_FAULTS && 'requires isolated fault triggers')
    },
    async (t) => {
      const { Client } = await import('pg');
      const f = await fixture(t);
      const owner = await createSharedAdmission({
        directory: f.directory,
        routeId: 'fixture-route',
        capacity: 1,
        postgres: f.postgres('fixture-route')
      });
      const session = await openSession({ directory: f.directory, postgres: f.postgres('runs') });
      const control = new Client({ connectionString });
      await control.connect();
      t.after(async () => {
        session.close();
        owner.close();
        await control.end();
      });
      const scopeOf = async (binding, kind) => {
        const rows = await openPostgresRows(binding, { kind, existingOnly: true, readOnly: true });
        try {
          return rows.row('SELECT open_etf_runtime.scope_key() AS scope').scope;
        } finally {
          rows.close();
        }
      };
      const sessionScope = await scopeOf(f.postgres('runs'), 'session');
      const routeScope = await scopeOf(f.postgres('fixture-route'), 'admission');
      const stop = f.launch('capacity', 'fault-injection');
      assert.equal(await stop.next(), 'dispatched');
      const [ticket] = (await owner.snapshot()).requests;
      const recover = async () => {
        const worker = f.launch(recoveryMode, 'recover');
        assert.equal(await worker.next(), 'ready');
        worker.proceed(ticket);
        return worker.next();
      };

      await control.query('INSERT INTO fixture_probe.faults(scope, phase) VALUES ($1,$2)', [
        sessionScope,
        'cancel'
      ]);
      assert.deepEqual(await recover(), { code: 'POSTGRES_SQL_P0001' });
      assert.equal(session.inspect('fault-injection').status, 'active');
      const unchanged = await owner.inspect(ticket.ticketId);
      assert.equal(unchanged.state, 'dispatched');
      assert.equal(unchanged.expiryStop, undefined);
      assert.equal(unchanged.localRelease, undefined);
      assert.equal((await owner.snapshot()).occupied, 1);

      await control.query('DELETE FROM fixture_probe.faults WHERE scope=$1', [sessionScope]);
      await control.query('INSERT INTO fixture_probe.faults(scope, phase) VALUES ($1,$2)', [
        routeScope,
        'release'
      ]);
      assert.deepEqual(await recover(), { code: 'POSTGRES_SQL_P0001' });
      assert.equal(session.inspect('fault-injection').status, 'cancelled');
      const held = await owner.inspect(ticket.ticketId);
      assert.equal(held.state, 'unknown');
      assert.equal(held.expiryStop.originalTicketSha256, ticket.ticketSha256);
      assert.equal(held.localRelease, undefined);
      assert.equal((await owner.snapshot()).occupied, 1);

      await control.query('DELETE FROM fixture_probe.faults WHERE scope=$1', [routeScope]);
      const receipt = await recover();
      assert.deepEqual([receipt.remote, receipt.billing], ['unknown', 'unknown']);
      assert.deepEqual(await recover(), receipt);
      assert.equal(
        (await owner.inspect(ticket.ticketId)).localRelease.operationId,
        receipt.operationId
      );
      assert.equal((await owner.snapshot()).occupied, 0);
      assert.equal((await owner.snapshot()).requests.length, 1);
      assert.equal(session.inspect('fault-injection').rootUsage.model, 1);
      stop.proceed();
      await stop.next();
    }
  );
}

test(
  'the final PostgreSQL dispatch transition holds the Session fence through the ticket update',
  realDatabase,
  async (t) => {
    const { Client } = await import('pg');
    const f = await fixture(t);
    const owner = await createSharedAdmission({
      directory: f.directory,
      routeId: 'fixture-route',
      postgres: f.postgres('fixture-route')
    });
    const store = await openSession({ directory: f.directory, postgres: f.postgres('runs') });
    t.after(() => {
      owner.close();
      store.close();
    });
    const scopeOf = async (namespace, kind) => {
      const metadata = await openPostgresRows(f.postgres(namespace), { kind, readOnly: true });
      try {
        return metadata.row('SELECT open_etf_runtime.scope_key() AS scope').scope;
      } finally {
        metadata.close();
      }
    };
    const routeScope = await scopeOf('fixture-route', 'admission');
    const sessionScope = await scopeOf('runs', 'session');
    const actor = f.launch('gate', 'dispatch-fence');
    assert.equal(await actor.next(), 'before-dispatch');
    const [ticket] = (await owner.snapshot()).requests;
    assert.equal(ticket.state, 'admitted');

    const observer = new Client({ connectionString });
    await observer.connect();
    let actorOutcome;
    let dispatch;
    try {
      await observer.query('BEGIN');
      await observer.query("SELECT set_config('open_etf_runtime.scope',$1,true)", [routeScope]);
      const row = await observer.query(
        'SELECT request_id FROM open_etf_runtime.requests WHERE request_id=$1 FOR UPDATE',
        [ticket.ticketId]
      );
      assert.equal(row.rowCount, 1);
      dispatch = actor.next().then((outcome) => (actorOutcome = outcome));
      actor.proceed();
      const until = Date.now() + 10000;
      let blocked = false;
      do {
        // The lock holder stays in one transaction, but PostgreSQL caches its
        // pg_stat_activity view. A native dispatch may open a new connection
        // after the first poll, so refresh the view without dropping the lock.
        await observer.query('SELECT pg_stat_clear_snapshot()');
        const waiting = await observer.query(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity w
        WHERE pg_backend_pid() = ANY(pg_blocking_pids(w.pid))) AS value`);
        blocked = waiting.rows[0].value;
        if (!blocked) await delay(10);
      } while (!blocked && actorOutcome === undefined && Date.now() < until);
      if (!blocked) {
        const code = actorOutcome?.code;
        const outcome =
          typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,69}$/.test(code)
            ? code
            : actorOutcome === undefined
              ? 'PENDING'
              : actorOutcome === 'worker exited'
                ? 'WORKER_EXITED'
                : actorOutcome === 'dispatched'
                  ? 'DISPATCHED_WITHOUT_OBSERVED_LOCK'
                  : 'UNCLASSIFIED';
        t.diagnostic('open_etf_dispatch_fence ' + outcome);
      }
      assert.equal(blocked, true, 'the worker attempted the locked ticket update');
      const key = Buffer.from(sessionScope.slice(0, 16), 'hex').readBigInt64BE().toString();
      const probe = await observer.query(
        'SELECT pg_try_advisory_xact_lock($1::bigint) AS acquired',
        [key]
      );
      assert.equal(
        probe.rows[0].acquired,
        false,
        'Session must be locked throughout the Admission CAS'
      );
    } finally {
      await observer.query('ROLLBACK');
      await observer.end();
    }
    assert.equal(await dispatch, 'dispatched');
    actor.proceed();
    assert.equal(await actor.next(), 'completed');

    const cancelled = f.launch('gate', 'cancel-before-dispatch');
    assert.equal(await cancelled.next(), 'before-dispatch');
    assert.equal(store.cancel('cancel-before-dispatch').status, 'cancelled');
    cancelled.proceed();
    const outcome = await cancelled.next();
    assert.notEqual(outcome, 'dispatched');
    assert.notEqual(outcome, 'worker exited');
    const cancelledTicket = (await owner.snapshot()).requests.find(
      (r) => r.runId === 'cancel-before-dispatch'
    );
    assert.equal(cancelledTicket.state, 'cancelled');
    assert.equal((await owner.snapshot()).occupied, 0);
  }
);

test(
  'direct PostgreSQL Admission opens and cold reads without allocating a bridge Worker',
  realDatabase,
  async (t) => {
    const f = await fixture(t);
    const { default: threads } = await import('node:worker_threads');
    const { syncBuiltinESMExports } = await import('node:module');
    const OriginalWorker = threads.Worker;
    let allocated = 0;
    threads.Worker = class extends OriginalWorker {
      constructor(source, ...args) {
        if (String(source).endsWith('/postgres-client-worker.mjs')) {
          allocated++;
          assert.fail('direct PostgreSQL Admission allocated a bridge Worker');
        }
        super(source, ...args);
      }
    };
    syncBuiltinESMExports();
    t.after(() => {
      threads.Worker = OriginalWorker;
      syncBuiltinESMExports();
      assert.equal(allocated, 0);
    });
    const bridge = t.mock.method(Atomics, 'wait', () =>
      assert.fail('direct PostgreSQL Admission used a blocking wait')
    );
    const options = {
      directory: f.directory,
      routeId: 'fixture-route',
      postgres: f.postgres('fixture-route'),
      capacity: 5,
      maxAttempts: 1
    };
    const writer = await createSharedAdmission(options);
    const original = await writer.snapshot();
    assert.deepEqual(original, {
      routeId: 'fixture-route',
      capacity: 5,
      maxQueue: 8,
      occupied: 0,
      requests: []
    });
    assert.equal(await writer.attemptLimitReached(), false);
    writer.close();
    assert.throws(() => writer.snapshot(), { code: 'POSTGRES_OWNER_CLOSED' });
    const reader = await createSharedAdmission({ ...options, readOnly: true });
    try {
      assert.deepEqual(await reader.snapshot(), original);
      assert.equal(reader.releaseUnknown, undefined);
    } finally {
      reader.close();
    }
    assert.equal(bridge.mock.callCount(), 0);
  }
);

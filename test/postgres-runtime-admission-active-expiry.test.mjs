import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import test from 'node:test';
import pg from 'pg';
import { createSharedAdmission, openPostgresAdmissionReader } from '../src/admission/owner.mts';
import {
  POSTGRES_SCOPE_LOCK,
  postgresOwnerScope,
  postgresScopeLockKey
} from '../src/postgres/owner-scope.mts';
import { run, submitRun } from '../src/composition/runtime.mts';
import { inspectExistingPostgresSession, openSession } from '../src/session/owner.mts';

const pgUrl = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const settings = { skip: !pgUrl && 'requires a disposable PostgreSQL role', timeout: 28000 };
const bindings = {
  gateway: {
    mode: 'fixture',
    provider: 'local',
    protocol: 'fixture@1',
    model: 'synthetic',
    version: '1'
  },
  plugins: [],
  adapters: []
};
const lookup = ({ workspace, namespace }) => ({ workspace, namespace, connectionString: pgUrl });

async function fixture(t) {
  const folder = await mkdtemp(join(tmpdir(), 'pg-active-expiry-'));
  const workspace = randomUUID();
  const clock = Date.now();
  const sessionBinding = lookup({ workspace, namespace: 'session' });
  const admissionBinding = lookup({ workspace, namespace: 'admission' });
  const otherBinding = lookup({ workspace, namespace: 'independent' });
  const sessionDir = join(folder, 'session'),
    admissionDir = join(folder, 'admission');
  const independentDir = join(folder, 'independent');
  const session = await openSession({
    directory: sessionDir,
    postgres: sessionBinding,
    clock: () => clock,
    leaseMs: 30000
  });
  const independent = await openSession({
    directory: independentDir,
    postgres: otherBinding,
    clock: () => clock,
    leaseMs: 30000
  });
  const owner = await createSharedAdmission({
    directory: admissionDir,
    postgres: admissionBinding,
    routeId: 'synthetic-expiry'
  });
  const reader = await openPostgresAdmissionReader({
    directory: admissionDir,
    postgres: admissionBinding,
    routeId: 'synthetic-expiry'
  });
  t.after(async () => {
    reader.close();
    owner.close();
    session.close();
    independent.close();
    await rm(folder, { recursive: true, force: true });
  });
  const inspect = async () =>
    (
      await inspectExistingPostgresSession({
        directory: sessionDir,
        postgres: sessionBinding,
        runId: 'target'
      })
    ).run;
  const args = (store, runId, gateway) => ({
    question: 'Independently verify the synthetic active reservation.',
    gateway,
    requireReport: false,
    outputRoot: join(folder, 'outputs'),
    limits: { maxRounds: 2, maxTools: 2, timeoutMs: 20000 },
    durable: { store, runId, grantId: runId, bindings, checkpointAccess: 'postgres-async@1' }
  });
  const otherArgs = args(independent, 'other', {
    mode: 'fixture',
    next() {
      assert.fail('independent read must not dispatch');
    }
  });
  await submitRun(otherArgs);
  return {
    owner,
    reader,
    session,
    inspect,
    independent,
    admissionBinding,
    attach(gateway) {
      return args(session, 'target', owner.wrap(gateway, { session, runId: 'target' }));
    },
    async cold() {
      const text = `import { inspectExistingPostgresSession } from './src/session/owner.mts';
        import { openPostgresAdmissionReader } from './src/admission/owner.mts';
        Atomics.wait = () => { process.exit(91) };
        const [sessionDir, admissionDir, workspace] = process.argv.slice(1);
        const binding = (namespace) => ({ workspace, namespace, connectionString: process.env.OPEN_ETF_TEST_POSTGRES_URL });
        const reader = await openPostgresAdmissionReader({ directory: admissionDir, postgres: binding('admission'), routeId:'synthetic-expiry' });
        try {
          const { run } = await inspectExistingPostgresSession({directory: sessionDir, postgres:binding('session'), runId:'target'});
          console.log(JSON.stringify({run, ledger:await reader.snapshot()}));
        } finally { reader.close() }`;
      const { stdout } = await promisify(execFile)(
        process.execPath,
        ['--input-type=module', '-e', text, '--', sessionDir, admissionDir, workspace],
        { timeout: 9000, env: { OPEN_ETF_TEST_POSTGRES_URL: pgUrl } }
      );
      return JSON.parse(stdout);
    }
  };
}

test(
  'native active expiry drains an abort-ignoring original under a checked Admission lock',
  settings,
  async (t) => {
    const f = await fixture(t);
    const opened = Promise.withResolvers(),
      provider = Promise.withResolvers();
    let calls = 0,
      providerSignal;
    const args = f.attach({
      mode: 'fixture',
      next({ signal }) {
        providerSignal = signal;
        calls++;
        opened.resolve();
        return provider.promise;
      }
    });
    const bridge = t.mock.method(Atomics, 'wait', () =>
      assert.fail('active expiry used synchronous PG')
    );
    await submitRun(args);
    let settled = false;
    const running = run(args).then(
      (result) => {
        settled = true;
        return { result };
      },
      (error) => ({ error })
    );
    await Promise.race([
      opened.promise,
      running.then(({ error }) => {
        throw error ?? new Error('expired fixture did not reach gateway');
      })
    ]);
    const prior = (await f.reader.snapshot()).requests[0];
    assert.equal(prior.state, 'dispatched');
    const original = await f.inspect();
    assert.equal(original.snapshot.gatewayOutcome, 'unknown');
    const blocker = new pg.Client({ connectionString: pgUrl });
    const observer = new pg.Client({ connectionString: pgUrl });
    await Promise.all([blocker.connect(), observer.connect()]);
    const [{ pid }] = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows;
    await blocker.query('BEGIN');
    await blocker.query(POSTGRES_SCOPE_LOCK, [
      postgresScopeLockKey(postgresOwnerScope(f.admissionBinding, 'admission'))
    ]);
    const blocked = async () =>
      (
        await observer.query(
          'SELECT EXISTS (SELECT FROM pg_locks WHERE NOT granted AND $1=ANY(pg_blocking_pids(pid))) AS blocked',
          [pid]
        )
      ).rows[0].blocked;
    try {
      t.mock.timers.enable({ apis: ['Date'], now: prior.createdAt + 7200001 });
      const limit = performance.now() + 5000;
      while (!(await blocked())) {
        assert.ok(
          performance.now() < limit,
          'native expiry did not wait on the real Admission lock'
        );
        await delay(20);
      }
      provider.resolve({
        kind: 'final',
        text: 'Late original fulfillment must not be adopted.',
        usage: null
      });
      assert.equal((await f.independent.inspectAsync('other')).runId, 'other');
      assert.equal((await f.inspect()).status, 'active');
      assert.equal((await f.reader.snapshot()).requests[0].state, 'dispatched');
      assert.equal(providerSignal.aborted, false, 'an uncommitted stop is not confirmed');
      assert.equal(settled, false);
      assert.ok(await blocked());
    } finally {
      provider.resolve({ kind: 'final', text: 'Late transport result.', usage: null });
      await blocker.query('ROLLBACK');
      await Promise.all([blocker.end(), observer.end()]);
      await running;
    }
    const { result, error } = await running;
    if (error) throw error;
    assert.equal(result.status, 'cancelled');
    assert.equal(providerSignal.aborted, true);
    const { run: stopped, ledger } = await f.cold();
    assert.deepEqual(stopped, await f.inspect());
    assert.deepEqual(ledger, await f.reader.snapshot());
    assert.equal(stopped.status, 'cancelled');
    assert.equal(stopped.fence, original.fence);
    assert.equal(stopped.owner, null);
    assert.equal(stopped.leaseUntil, 0);
    assert.equal(stopped.snapshot.answer, '');
    assert.equal(stopped.snapshot.gatewayOutcome, 'unknown');
    assert.deepEqual(stopped.rootUsage, { model: 1, tool: 0 });
    assert.equal(ledger.requests.length, 1);
    const [ticket] = ledger.requests;
    assert.equal(ticket.ticketId, prior.ticketId);
    assert.equal(ticket.state, 'unknown');
    assert.equal(ticket.expiryStop.originalTicketSha256, prior.ticketSha256);
    assert.equal(ticket.expiryStop.remoteOutcome, 'unknown');
    assert.equal(ticket.localRelease, undefined);
    assert.equal(ledger.occupied, 1, 'a stop is not a release or refund');
    assert.equal((await run(args)).status, 'cancelled', 'reopening cannot redispatch the original');
    assert.equal(calls, 1);
    assert.equal(bridge.mock.callCount(), 0);
  }
);

for (const applied of [true, false]) {
  test(
    `native active expiry does not retry after a lost ${applied ? 'commit' : 'rollback'} acknowledgement`,
    settings,
    async (t) => {
      const f = await fixture(t);
      const opened = Promise.withResolvers();
      let calls = 0;
      const args = f.attach({
        mode: 'fixture',
        next() {
          calls++;
          opened.resolve();
          return new Promise(() => {}); // Original provider is unavailable; it never returns a final answer.
        }
      });
      const bridge = t.mock.method(Atomics, 'wait', () =>
        assert.fail('expiry ACK recovery used the synchronous bridge')
      );
      const stopping = new WeakSet();
      let inserts = 0,
        missing = 0;
      const query = pg.Client.prototype.query;
      t.mock.method(pg.Client.prototype, 'query', function (sql, ...params) {
        if (typeof sql === 'string' && sql.startsWith('INSERT INTO expiry_stops')) {
          stopping.add(this);
          inserts++;
        }
        if (sql === 'COMMIT' && stopping.delete(this)) {
          missing++;
          return query.call(this, applied ? 'COMMIT' : 'ROLLBACK', ...params).then(() => {
            throw new Error('synthetic missing PostgreSQL stop acknowledgement');
          });
        }
        return query.call(this, sql, ...params);
      });
      await submitRun(args);
      const running = run(args).then(
        (result) => ({ result }),
        (error) => ({ error })
      );
      await Promise.race([
        opened.promise,
        running.then(({ error }) => {
          throw error ?? new Error('expiry ACK fixture did not first dispatch');
        })
      ]);
      const prior = (await f.reader.snapshot()).requests[0];
      t.mock.timers.enable({ apis: ['Date'], now: prior.createdAt + 7200001 });
      const { result, error } = await running;
      if (error) throw error;
      assert.equal(result.status, applied ? 'cancelled' : 'failed');
      const cold = await f.cold();
      const [ticket] = cold.ledger.requests;
      assert.equal(cold.ledger.requests.length, 1);
      assert.equal(ticket.ticketId, prior.ticketId);
      assert.equal(ticket.state, 'unknown');
      assert.equal(
        ticket.expiryStop?.originalTicketSha256,
        applied ? prior.ticketSha256 : undefined
      );
      assert.equal(cold.ledger.occupied, 1);
      assert.equal(ticket.localRelease, undefined);
      assert.equal(cold.run.snapshot.answer, '');
      assert.equal(cold.run.snapshot.gatewayOutcome, 'unknown');
      assert.deepEqual(cold.run.rootUsage, { model: 1, tool: 0 });
      assert.equal((await run(args)).status, result.status);
      assert.deepEqual(await f.cold(), cold);
      assert.equal(calls, 1);
      assert.equal(inserts, 1);
      assert.equal(missing, 1);
      assert.equal(bridge.mock.callCount(), 0);
    }
  );
}

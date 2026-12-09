import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import pg from 'pg';
import { withExistingPostgresSession } from '../src/postgres-async-transaction.mjs';
import { postgresOwnerScope, postgresScopeLockKey } from '../src/postgres-owner-scope.mjs';
import { confirmScheduledRun, materializeScheduledRun } from '../src/runtime.mjs';
import { SCHEDULE_COMPOSITION_BINDING, SCHEDULE_PROFILE } from '../src/schedule.mjs';
import { openSession } from '../src/session.mjs';
import { workRun } from '../src/worker.mjs';

const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const enabled = process.env.OPEN_ETF_TEST_SCHEDULE_HEARTBEAT_GATE === '1';

// The watchdog holds the actual PG lock out of process so a regression in the
// synchronous bridge cannot make the fixture itself wait indefinitely.
const watchdogSource = String.raw`
  const { parentPort, workerData } = require('node:worker_threads');
  const pg = require('pg');
  (async () => {
    const client = new pg.Client({ connectionString: workerData.connectionString });
    try {
      await client.connect();
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [workerData.scopeKey]);
      parentPort.postMessage({ pid: client.processID });
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 4800);
        parentPort.once('message', () => { clearTimeout(timer); resolve(); });
      });
      await client.query('ROLLBACK');
    } finally {
      await client.end();
      parentPort.close();
    }
  })().catch(() => { parentPort.postMessage({ failed: true }); parentPort.close(); });
`;

async function assertHeartbeat(t, underLock) {
  const modelReturnsUnderLock = underLock === 'model-return';
  const cancelUnderLock = underLock === 'cancel';
  const caller = new AbortController();
  await mkdir('test-output', { recursive: true });
  const directory = await mkdtemp(resolve('test-output/pg-scheduled-heartbeat-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const workspace = randomUUID();
  const postgres = { connectionString, workspace, namespace: 'scheduled' };
  const independent = { connectionString, workspace, namespace: 'independent' };
  const due = Date.now() - 100;
  let clock = due - 10;
  await mkdir(join(directory, 'scheduled'));
  await mkdir(join(directory, 'independent'));
  const store = await openSession({
    directory: join(directory, 'scheduled'),
    postgres,
    profile: SCHEDULE_PROFILE,
    clock: () => clock,
    leaseMs: 4500
  });
  const other = await openSession({
    directory: join(directory, 'independent'),
    postgres: independent
  });
  const observer = new pg.Client({ connectionString });
  const modelEntered = Promise.withResolvers();
  const modelReturn = Promise.withResolvers();
  const modelReturned = Promise.withResolvers();
  let worker,
    pending,
    calls = 0;
  const bindings = {
    gateway: {
      mode: 'fixture',
      provider: 'synthetic',
      protocol: 'fixture@1',
      model: 'scheduled-lock',
      version: '1'
    },
    plugins: [],
    adapters: [{ id: 'publication', version: 'publication@1' }, SCHEDULE_COMPOSITION_BINDING]
  };
  const options = {
    question: 'Read the synthetic page and save a report.',
    documentCatalog: {
      schemaVersion: 'document-catalog@1',
      id: 'schedule-library',
      documents: [
        { id: 'synthetic-a', name: 'Synthetic A', version: '1', pages: ['A synthetic page.'] }
      ]
    },
    allowedDocuments: ['synthetic-a'],
    allowedTools: ['read_page', 'read_result', 'save_report'],
    requireReport: true,
    publication: true,
    outputRoot: join(directory, 'runs'),
    limits: { maxRounds: 5, maxTools: 4, timeoutMs: 120000 },
    gateway: {
      mode: 'fixture',
      async next({ messages }) {
        calls++;
        if (calls === 1) {
          modelEntered.resolve();
          await modelReturn.promise;
          modelReturned.resolve();
          return {
            kind: 'calls',
            calls: [
              {
                id: 'read',
                name: 'read_page',
                arguments: { documentId: 'synthetic-a', page: 1 }
              }
            ]
          };
        }
        if (calls === 2)
          return {
            kind: 'calls',
            calls: [
              {
                id: 'save',
                name: 'save_report',
                arguments: {
                  text: '# Synthetic report',
                  sourceIds: [messages.at(-1).result.value.sourceId]
                }
              }
            ]
          };
        return { kind: 'final', text: 'Done.' };
      }
    },
    durable: { store, grantId: 'schedule-lock-fixture', bindings }
  };
  try {
    await observer.connect();
    const confirmed = await confirmScheduledRun(options, {
      scheduleId: 'heartbeat',
      definitionRevision: 1,
      scheduledInstant: new Date(due).toISOString(),
      timeZone: 'UTC',
      maxLatenessMs: 60000
    });
    clock = due;
    const materialized = await materializeScheduledRun(options, confirmed.reference);
    pending = workRun({
      ...options,
      signal: caller.signal,
      durable: { ...options.durable, runId: materialized.runId }
    });
    void pending.then(
      () => modelEntered.reject(new Error('Worker stopped before the fixture model')),
      modelEntered.reject
    );
    await modelEntered.promise;
    const originalLease = store.inspect(materialized.runId).leaseUntil;
    const scopeKey = postgresScopeLockKey(postgresOwnerScope(postgres, 'session'));
    worker = new Worker(watchdogSource, {
      eval: true,
      workerData: { connectionString, scopeKey }
    });
    const lockMessage = await new Promise((res, rej) => {
      worker.once('message', res);
      worker.once('error', rej);
    });
    assert.ok(
      Number.isInteger(lockMessage.pid),
      'independent watchdog acquired a real PostgreSQL lock'
    );
    const isBlocking = async () =>
      (
        await observer.query(
          'SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE $1::integer = ANY(pg_blocking_pids(pid))) AS waiting',
          [lockMessage.pid]
        )
      ).rows[0].waiting;
    clock += 25;
    const waitUntil = Date.now() + 3500;
    while (!(await isBlocking()) && Date.now() < waitUntil) await delay(15);
    assert.equal(
      await isBlocking(),
      true,
      'scheduled heartbeat did not remain observable while PostgreSQL held the lock'
    );
    if (modelReturnsUnderLock) {
      modelReturn.resolve();
      await modelReturned.promise;
      // Let the caller consume the result before reading from another scope.
      // Without this turn the read could finish before the competing write starts.
      await delay(25);
    }
    if (cancelUnderLock) caller.abort();
    const startedAt = performance.now();
    const observed = await withExistingPostgresSession(
      independent,
      { profileVersion: 2 },
      async (tx) => (await tx.query('SELECT profile_version FROM owner_bindings')).rows[0]
    );
    assert.equal(observed.profile_version, 2);
    assert.ok(performance.now() - startedAt <= 1500, 'independent read exceeded 1.5 seconds');
    assert.equal(
      await isBlocking(),
      true,
      'independent read must complete before unlocking the heartbeat'
    );
    worker.postMessage('release');
    const leaseDeadline = Date.now() + 3500;
    const readLease = () =>
      withExistingPostgresSession(
        postgres,
        { profileVersion: 5 },
        async (tx) =>
          (await tx.query('SELECT lease_until FROM runs WHERE run_id=$1', [materialized.runId]))
            .rows[0].lease_until
      );
    if (!modelReturnsUnderLock && !cancelUnderLock) {
      // The racing completion may clear the lease before it can be sampled.
      // The quiet case separately proves that heartbeat renewal was committed.
      while (Number(await readLease()) <= originalLease && Date.now() < leaseDeadline)
        await delay(15);
      assert.ok(
        Number(await readLease()) > originalLease,
        'scheduled heartbeat did not advance the lease'
      );
    }
    modelReturn.resolve();
    const result = await pending;
    assert.equal(result.run.status, cancelUnderLock ? 'cancelled' : 'completed');
    if (cancelUnderLock) assert.equal(result.publication, null);
    else assert.ok(result.publication);
    const expectedCalls = cancelUnderLock ? 1 : 3;
    assert.equal(calls, expectedCalls);
    assert.equal(
      (await materializeScheduledRun(options, confirmed.reference)).runId,
      materialized.runId
    );
    assert.equal(calls, expectedCalls, 'the same occurrence must not be dispatched twice');
  } finally {
    await worker?.terminate().catch(() => {});
    modelReturn.resolve();
    await pending?.catch(() => {});
    await observer.end().catch(() => {});
    other.close();
    store.close();
  }
}

for (const [underLock, description] of [
  [
    'heartbeat',
    'scheduled heartbeat does not block an independent Session read while PostgreSQL holds its lock'
  ],
  [
    'model-return',
    'a model returning during a blocked scheduled heartbeat does not block an independent Session read'
  ],
  [
    'cancel',
    'caller cancellation of a locked scheduled run does not block an independent Session read'
  ]
])
  test(
    description,
    {
      skip:
        (!connectionString || !enabled) &&
        'requires opt-in and a disposable PostgreSQL runtime role',
      timeout: 25000
    },
    (t) => assertHeartbeat(t, underLock)
  );

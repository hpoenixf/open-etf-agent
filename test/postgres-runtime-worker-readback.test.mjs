import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import {
  POSTGRES_SCOPE_LOCK,
  postgresOwnerScope,
  postgresScopeLockKey
} from '../src/postgres/owner-scope.mts';
import { run, submitRun } from '../src/composition/runtime.mts';
import { openSession } from '../src/session/owner.mts';
import { workRun } from '../src/runtime/worker.mts';

const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;

test(
  'the default worker reads its finished run and original receipt while the real Session lock is held',
  { skip: !connectionString && 'requires a disposable PostgreSQL role', timeout: 20000 },
  async (t) => {
    const output = resolve('test-output');
    await mkdir(output, { recursive: true });
    const directory = await mkdtemp(join(output, 'pg-worker-readback-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const postgres = { connectionString, workspace: randomUUID(), namespace: 'worker-readback' };
    const session = await openSession({ directory, postgres });
    t.after(() => session.close());
    const locker = new pg.Client({ connectionString, connectionTimeoutMillis: 3000 });
    await locker.connect();
    t.after(() => locker.end());

    let modelCalls = 0;
    const reads = [];
    const store = {
      ...session,
      async inspectWorkerCompletionAsync(runId, includePublication) {
        await locker.query('BEGIN');
        await locker.query(POSTGRES_SCOPE_LOCK, [
          postgresScopeLockKey(postgresOwnerScope(postgres, 'session'))
        ]);
        const guard = t.mock.method(Atomics, 'wait', () => {
          throw new Error('completion used the legacy bridge');
        });
        try {
          const start = performance.now();
          const saved = await session.inspectWorkerCompletionAsync(runId, includePublication);
          assert.equal(saved.run.status, 'completed');
          assert.equal(guard.mock.callCount(), 0);
          assert.equal(runId, 'work');
          assert.equal(includePublication, true);
          reads.push(structuredClone(saved));
          t.diagnostic(
            'Read committed status and receipt with Session lock held (ms): ' +
              Math.round(performance.now() - start)
          );
          return saved;
        } finally {
          guard.mock.restore();
          await locker.query('ROLLBACK');
        }
      }
    };
    const options = {
      question: 'Finish this synthetic task.',
      outputRoot: join(directory, 'runs'),
      requireReport: false,
      publication: true,
      limits: { maxRounds: 3, maxTools: 3, timeoutMs: 10000 },
      gateway: {
        mode: 'fixture',
        async next() {
          modelCalls++;
          return { kind: 'final', text: 'Original bounded PostgreSQL answer.' };
        }
      },
      durable: {
        store,
        runId: 'work',
        grantId: 'fixture-grant',
        bindings: {
          gateway: {
            mode: 'fixture',
            provider: 'synthetic',
            protocol: 'fixture@1',
            model: 'worker-readback',
            version: '1'
          },
          plugins: [],
          adapters: [{ id: 'publication', version: 'publication@1' }]
        }
      }
    };
    assert.equal(store.checkpointAccess, 'postgres-async@1');
    await submitRun(options);
    const finished = await workRun(options);
    const original = { run: finished.run, publication: finished.publication };
    assert.deepEqual(reads.splice(0), [original], 'fresh worker reads one committed receipt');

    // Session now selects native checkpoint access by default. On a terminal
    // re-entry Runtime compares the stored fence, snapshot and receipt before
    // returning. Worker then reads its own result, even for a settled run.
    // Probe Runtime alone to account for that read without replaying a charge.
    const resumed = await run(options);
    assert.equal(resumed.runId, finished.run.runId);
    assert.deepEqual(resumed.rootUsage, finished.run.rootUsage);
    assert.deepEqual(resumed.publication, finished.publication);
    assert.deepEqual(reads.splice(0), [original], 'terminal Runtime validates one original');
    const repeated = await workRun(options);
    assert.deepEqual(
      reads.splice(0),
      [original, original],
      'terminal proof and worker readback agree'
    );
    assert.equal(repeated.run.fence, finished.run.fence);
    assert.deepEqual(repeated.run.rootUsage, finished.run.rootUsage);
    assert.equal(finished.workerStatus, 'settled');
    assert.deepEqual(finished.run.rootUsage, { model: 1, tool: 0 });
    assert.equal(finished.publication?.revision, 1);
    assert.deepEqual(repeated.publication, finished.publication);
    assert.deepEqual(repeated.run, finished.run);
    const saved = await session.confirmPublicationAsync(finished.publication);
    assert.equal(saved.content.text, 'Original bounded PostgreSQL answer.');
    assert.equal(modelCalls, 1);
    assert.equal((await session.publicationRevisionsAsync('work')).length, 1);
  }
);

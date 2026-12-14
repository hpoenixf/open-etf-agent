import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import pg from 'pg';
import {
  POSTGRES_SCOPE_LOCK,
  postgresOwnerScope,
  postgresScopeLockKey
} from '../src/postgres/owner-scope.mts';
import { PUBLICATION_BINDING } from '../src/artifacts/publication.mts';
import { run } from '../src/composition/runtime.mts';
import { openSession } from '../src/session/owner.mts';

const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const body = 'Synthetic answer preserved exactly.\n第二行。';
const bindings = {
  gateway: {
    mode: 'fixture',
    provider: 'local',
    protocol: 'fixture@1',
    model: 'terminal-ack',
    version: '1'
  },
  plugins: [],
  adapters: [PUBLICATION_BINDING]
};
const terminalSql =
  'UPDATE runs SET snapshot=$1,status=$2,owner=NULL,lease_until=0 WHERE run_id=$3 RETURNING *';
const releaseSql = 'UPDATE runs SET owner=NULL,lease_until=0 WHERE run_id=$1';

for (const fault of ['none', 'lost-commit', 'rolled-back']) {
  test(
    'native terminal write and acknowledgement under a PostgreSQL owner lock: ' + fault,
    { skip: !connectionString && 'requires a disposable PostgreSQL role', timeout: 25000 },
    async (t) => {
      await mkdir('test-output', { recursive: true });
      const dir = await mkdtemp(resolve('test-output/pg-terminal-ack-'));
      const options = {
        directory: join(dir, 'session'),
        leaseMs: 30000,
        postgres: { connectionString, workspace: randomUUID(), namespace: 'terminal-ack' }
      };
      const own = await openSession(options);
      const other = await openSession({
        ...options,
        directory: join(dir, 'other-session'),
        postgres: { ...options.postgres, workspace: randomUUID() }
      });
      const lock = new pg.Client({ connectionString, connectionTimeoutMillis: 3000 });
      await lock.connect();
      let reopened;
      t.after(async () => {
        await lock.end();
        reopened?.close();
        other.close();
        own.close();
        await rm(dir, { recursive: true, force: true });
      });
      let calls = 0;
      let publications = 0;
      function config(store, root) {
        return {
          question: 'Return the synthetic answer.',
          publication: true,
          outputRoot: join(dir, root),
          limits: { maxRounds: 2, maxTools: 2, timeoutMs: 30000 },
          gateway: {
            mode: 'fixture',
            async next() {
              calls++;
              return { kind: 'final', text: body };
            }
          },
          durable: {
            store,
            grantId: 'terminal-ack-grant',
            owner: 'terminal-owner',
            bindings,
            checkpointAccess: 'postgres-async@1',
            onPublication() {
              publications++;
            }
          }
        };
      }
      const independent = await run(config(other, 'other-out'));
      assert.equal(independent.status, 'completed');

      const scope = postgresOwnerScope(options.postgres, 'session');
      const [{ pid }] = (await lock.query('SELECT pg_backend_pid() AS pid')).rows;
      let armed = false;
      let terminalUpdates = 0;
      let releases = 0;
      let proofAttempts = 0;
      let snapshot;
      let targetRunId;
      const atomicWait = Atomics.wait;
      const guard = t.mock.method(Atomics, 'wait', (...args) => {
        if (armed) assert.fail('terminal path entered the synchronous PostgreSQL bridge');
        return atomicWait(...args);
      });
      const finishedClients = new WeakSet();
      const query = pg.Client.prototype.query;
      t.mock.method(pg.Client.prototype, 'query', function (sql, ...args) {
        if (sql === terminalSql) {
          terminalUpdates++;
          finishedClients.add(this);
        }
        if (sql === releaseSql) releases++;
        if (sql === 'COMMIT' && finishedClients.delete(this) && fault !== 'none') {
          // Real COMMIT or ROLLBACK, but the transaction owner only sees a
          // connection-style failure. Its next action must be fresh readback.
          return query
            .call(this, fault === 'lost-commit' ? 'COMMIT' : 'ROLLBACK', ...args)
            .then(() => {
              throw new Error('synthetic missing terminal acknowledgement');
            });
        }
        return query.call(this, sql, ...args);
      });

      let markStarted;
      const starting = new Promise((resolve) => {
        markStarted = resolve;
      });
      const wrapped = {
        ...own,
        async claimAsync(...args) {
          const claim = await own.claimAsync(...args);
          targetRunId = claim.runId;
          return {
            ...claim,
            async finishAsync(expected) {
              snapshot = structuredClone(expected);
              await lock.query('BEGIN');
              await lock.query(POSTGRES_SCOPE_LOCK, [postgresScopeLockKey(scope)]);
              armed = true;
              markStarted();
              return claim.finishAsync(expected);
            },
            confirmTerminalFinish() {
              assert.fail('native Runtime used the synchronous terminal readback');
            },
            async confirmTerminalFinishAsync(expected) {
              proofAttempts++;
              // Prove the receipt path is a read-only snapshot, not a new
              // writer. Re-hold the same advisory lock after COMMIT finished.
              await lock.query('BEGIN');
              await lock.query(POSTGRES_SCOPE_LOCK, [postgresScopeLockKey(scope)]);
              try {
                const proof = await claim.confirmTerminalFinishAsync(expected);
                if (fault === 'lost-commit') {
                  assert.deepEqual(proof, {
                    kind: 'same-fence-finish-committed',
                    status: 'completed'
                  });
                  assert.equal(
                    await claim.confirmTerminalFinishAsync({
                      ...expected,
                      rounds: expected.rounds + 1
                    }),
                    null
                  );
                } else assert.equal(proof, null);
                return proof;
              } finally {
                await lock.query('ROLLBACK');
              }
            }
          };
        }
      };
      const request = config(wrapped, 'own-out');
      const pending = run(request);
      const isWaiting = async () =>
        (
          await lock.query(
            'SELECT EXISTS(SELECT FROM pg_locks WHERE NOT granted AND $1=ANY(pg_blocking_pids(pid))) AS waiting',
            [pid]
          )
        ).rows[0].waiting;
      let result;
      try {
        await Promise.race([
          starting,
          pending.then(() => {
            assert.fail('Runtime exited before the terminal contention probe');
          })
        ]);
        const beforeWait = guard.mock.callCount();
        const deadline = Date.now() + 3000;
        while (!(await isWaiting()) && Date.now() < deadline) await delay(10);
        assert.equal(
          await isWaiting(),
          true,
          'terminal update waits on the actual PostgreSQL lock'
        );
        const begin = performance.now();
        assert.deepEqual(await other.confirmPublicationAsync(independent.publication), {
          receipt: independent.publication,
          content: { type: 'text', text: body }
        });
        const waiting = await own.inspectAsync(targetRunId);
        assert.equal(waiting.status, 'active');
        assert.equal(waiting.owner, 'terminal-owner');
        assert.equal(
          await isWaiting(),
          true,
          'other-session and same-Session snapshot reads finish under lock'
        );
        t.diagnostic(
          'Readback while terminal writer blocked (ms): ' + Math.round(performance.now() - begin)
        );
        await lock.query('ROLLBACK');
        result = await pending;
        assert.equal(guard.mock.callCount(), beforeWait, 'no terminal-path Atomics.wait calls');
      } finally {
        await lock.query('ROLLBACK');
        await pending.catch(() => {});
        armed = false;
      }

      assert.equal(result.status, fault === 'rolled-back' ? 'failed' : 'completed');
      assert.equal(result.code, fault === 'rolled-back' ? 'POSTGRES_ACK_UNKNOWN' : null);
      assert.equal(result.answer, body);
      assert.equal(terminalUpdates, 1);
      assert.equal(releases, 0);
      assert.equal(proofAttempts, fault === 'none' ? 0 : 1);
      assert.equal(calls, 2);
      assert.equal(publications, 2);
      const saved = await own.inspectAsync(targetRunId);
      if (fault === 'rolled-back') {
        assert.equal(saved.status, 'active');
        assert.equal(saved.owner, 'terminal-owner');
        assert.ok(saved.leaseUntil > Date.now());
        assert.equal((await own.confirmPublicationAsync(result.publication)).content.text, body);
      } else {
        assert.equal(saved.status, 'completed');
        assert.equal(saved.owner, null);
        assert.equal(saved.leaseUntil, 0);
        assert.deepEqual(saved.snapshot, snapshot);
        assert.throws(() => own.inspect(targetRunId), { code: 'POSTGRES_SYNC_SESSION_DISABLED' });
        own.close();
        reopened = await openSession({ ...options, existingOnly: true });
        assert.deepEqual(await reopened.inspectAsync(targetRunId), saved);
        const cold = await run({
          ...request,
          durable: { ...request.durable, store: reopened, runId: targetRunId }
        });
        assert.equal(cold.status, 'completed');
        assert.equal(cold.answer, body);
        assert.deepEqual(cold.publication, result.publication);
        assert.equal(calls, 2);
        assert.equal(publications, 2);
        assert.equal(terminalUpdates, 1);
        assert.equal((await reopened.publicationRevisionsAsync(targetRunId)).length, 1);
      }
    }
  );
}

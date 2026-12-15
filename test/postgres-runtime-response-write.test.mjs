import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { run } from '../src/composition/runtime.mts';
import { openSession, receiveExistingPostgresResponse } from '../src/session/owner.mts';
import { RESPONSE_BINDING, RESPONSE_PROFILE } from '../src/human/response.mts';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import pg from 'pg';
import {
  POSTGRES_SCOPE_LOCK,
  postgresOwnerScope,
  postgresScopeLockKey
} from '../src/postgres/owner-scope.mts';
import { importProjectSources } from '../src/research-project/sources.mts';
import {
  createResearchProject,
  inspectResearchCapacity,
  inspectResearchTask,
  respondResearchTask,
  submitResearchTask,
  workResearchTask
} from '../src/research-project/project.mts';

const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const realDatabase = {
  skip: !connectionString && 'requires a disposable PostgreSQL role',
  timeout: 25000
};
const proposal = (id, name, args) => ({ kind: 'calls', calls: [{ id, name, arguments: args }] });

for (const [interaction, asyncCheckpoint] of [
  [false, false],
  [true, false],
  [false, true],
  [true, true]
]) {
  test(
    `paused PostgreSQL project receives the same reply once and resumes (${interaction ? 'multi' : 'ordinary'}, ${asyncCheckpoint ? 'native checkpoint' : 'legacy checkpoint'})`,
    realDatabase,
    async (t) => {
      for (const [key, value] of Object.entries({
        OPEN_ETF_AGENT_RUNTIME_STORE: 'postgres',
        OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: connectionString
      })) {
        const old = process.env[key];
        process.env[key] = value;
        t.after(() => {
          if (old === undefined) delete process.env[key];
          else process.env[key] = old;
        });
      }
      const parent = resolve('test-output');
      await mkdir(parent, { recursive: true });
      const projectDir = await mkdtemp(join(parent, 'pg-response-write-'));
      t.after(() => rm(projectDir, { recursive: true, force: true }));
      const project = await createResearchProject({
        directory: projectDir,
        config: {
          schemaVersion: 'research-project@1',
          gateway: {
            mode: 'fixture',
            provider: 'local',
            protocol: 'fixture@1',
            model: 'interaction'
          },
          capabilities: ['report', 'response'],
          ...(interaction ? { interaction: { schemaVersion: 'human-interaction@1' } } : {})
        }
      });
      const source = join(projectDir, 'source.md');
      await writeFile(source, 'SYNTHETIC plan costs 12 credits.');
      const imported = await importProjectSources({ projectDir, files: [source] });
      const runId = 'reply',
        task = { projectDir, runId };
      let modelCalls = 0;
      const gateway = {
        mode: 'fixture',
        async next({ messages }) {
          modelCalls++;
          const results = messages.filter((m) => m.role === 'tool').map((m) => m.result.value);
          if (!results.some((value) => value?.text === 'basic'))
            return proposal('ask', 'ask_response', { question: 'Which plan?' });
          const proof = results.find((value) => value?.sourceId);
          if (!proof)
            return proposal('read', 'read_page', {
              documentId: imported.catalog.documents[0].id,
              page: 1
            });
          if (!results.some((value) => value?.path === 'report.md'))
            return proposal('save', 'save_report', {
              text: '# Answer\nBasic costs 12 credits.',
              sourceIds: [proof.sourceId]
            });
          return { kind: 'final', text: 'Saved the synthetic report.' };
        }
      };
      await submitResearchTask({
        ...task,
        question: 'Ask which plan and compare it.',
        sourceManifestSha256: imported.manifestSha256
      });
      const worker = {
        ...task,
        gateway,
        ...(asyncCheckpoint ? { checkpointAccess: 'postgres-async@1' } : {})
      };
      async function runAndCheckBridge() {
        if (!asyncCheckpoint) return workResearchTask(worker);
        const waits = t.mock.method(Atomics, 'wait', () =>
          assert.fail('native response worker entered the bridge')
        );
        try {
          const result = await workResearchTask(worker);
          assert.equal(waits.mock.callCount(), 0);
          return result;
        } finally {
          waits.mock.restore();
        }
      }
      const paused = await runAndCheckBridge();
      assert.equal(paused.workerStatus, 'awaiting-response', paused.run.snapshot.code);
      assert.equal(paused.run.owner, null);
      const request = {
        ...task,
        questionId: paused.questionId,
        responseId: 'first',
        text: 'basic'
      };
      const binding = { connectionString, workspace: project.projectId, namespace: runId };
      const blocker = new pg.Client({ connectionString, connectionTimeoutMillis: 3000 });
      await blocker.connect();
      t.after(() => blocker.end());
      const scope = postgresOwnerScope(binding, 'session');
      await blocker.query('BEGIN');
      await blocker.query(POSTGRES_SCOPE_LOCK, [postgresScopeLockKey(scope)]);
      const [{ pid }] = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows;
      const guard = t.mock.method(Atomics, 'wait', () => {
        throw new Error('response used the synchronous bridge');
      });
      // Lose one COMMIT acknowledgement after PostgreSQL actually commits.
      // The second identical submission must read the original receipt.
      const table = interaction ? 'human_interactions' : 'ordinary_responses';
      const query = pg.Client.prototype.query;
      const clients = new WeakSet();
      let writesSent = 0;
      const transport = t.mock.method(pg.Client.prototype, 'query', function (sql, ...params) {
        if (typeof sql === 'string' && sql.startsWith('UPDATE ' + table + ' SET response_id=')) {
          writesSent++;
          clients.add(this);
        }
        const result = query.call(this, sql, ...params);
        if (interaction && sql === 'COMMIT' && clients.delete(this))
          return result.then(() => {
            throw new Error('synthetic lost COMMIT acknowledgement');
          });
        return result;
      });
      const first = respondResearchTask(request);
      const second = respondResearchTask(request);
      const writes = Promise.allSettled([first, second]);
      let receipts;
      try {
        const isWaiting = async () =>
          (
            await blocker.query(
              'SELECT EXISTS(SELECT FROM pg_locks WHERE NOT granted AND $1=ANY(pg_blocking_pids(pid))) AS waiting',
              [pid]
            )
          ).rows[0].waiting;
        const deadline = Date.now() + 3000;
        while (!(await isWaiting()) && Date.now() < deadline) await delay(10);
        assert.equal(await isWaiting(), true, 'reply waits on the actual PostgreSQL lock');
        const start = performance.now();
        const current = await inspectResearchTask(task);
        assert.deepEqual(current.run.rootUsage, paused.run.rootUsage);
        assert.equal(current.run.snapshot.phase, 'awaiting-response');
        assert.equal(await isWaiting(), true, 'run inspection completes before releasing the lock');
        t.diagnostic(
          'Independent inspection with lock held (ms): ' + Math.round(performance.now() - start)
        );
        await blocker.query('ROLLBACK');
        const results = await writes;
        const failures = results.filter((result) => result.status === 'rejected');
        assert.deepEqual(
          failures.map((result) => result.reason.code),
          interaction ? ['POSTGRES_ACK_UNKNOWN'] : []
        );
        receipts = results
          .filter((result) => result.status === 'fulfilled')
          .map((result) => result.value);
        assert.ok(receipts[0]);
        await assert.rejects(respondResearchTask({ ...request, text: 'different' }), {
          code: 'RESPONSE_ID_CONFLICT'
        });
        await assert.rejects(respondResearchTask({ ...request, responseId: 'second' }), {
          code: 'QUESTION_ALREADY_ANSWERED'
        });
        assert.equal(guard.mock.callCount(), 0);
        assert.equal(
          writesSent,
          1,
          'duplicates and a lost acknowledgement must not repeat the UPDATE'
        );
      } finally {
        await blocker.query('ROLLBACK');
        await writes;
        transport.mock.restore();
        guard.mock.restore();
      }
      if (!interaction) assert.deepEqual(receipts[0], receipts[1]);
      assert.equal(modelCalls, 1);
      const readback = (await inspectResearchTask(task)).run;
      assert.deepEqual(readback.rootUsage, paused.run.rootUsage);
      assert.equal(readback.fence, paused.run.fence);
      const done = await runAndCheckBridge();
      assert.equal(done.workerStatus, 'settled');
      assert.equal(done.run.status, 'completed', done.run.snapshot.code);
      assert.equal(modelCalls, 4);
      const repeated = await runAndCheckBridge();
      assert.deepEqual(repeated.publication, done.publication);
      assert.deepEqual(repeated.run.rootUsage, done.run.rootUsage);
      assert.equal(modelCalls, 4);
      assert.deepEqual(await respondResearchTask(request), receipts[0]);
      if (asyncCheckpoint && !interaction) {
        const cancelTask = { projectDir, runId: 'cancel-during-dispatch' };
        await submitResearchTask({
          ...cancelTask,
          question: 'Hold the synthetic model request.',
          sourceManifestSha256: imported.manifestSha256
        });
        const controller = new AbortController();
        const starting = Promise.withResolvers();
        let dispatches = 0;
        const waits = t.mock.method(Atomics, 'wait', () =>
          assert.fail('native cancel entered the bridge')
        );
        const pending = workResearchTask({
          ...cancelTask,
          checkpointAccess: 'postgres-async@1',
          signal: controller.signal,
          gateway: {
            mode: 'fixture',
            async next({ signal }) {
              dispatches++;
              starting.resolve();
              await new Promise((resolve, reject) => {
                if (signal.aborted) reject(signal.reason);
                else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
              });
            }
          }
        });
        const cancelScope = postgresOwnerScope(
          { ...binding, namespace: cancelTask.runId },
          'session'
        );
        try {
          await Promise.race([
            starting.promise,
            pending.then((exited) =>
              assert.fail('worker exited before fixture dispatch: ' + exited.observationCode)
            )
          ]);
          await blocker.query('BEGIN');
          await blocker.query(POSTGRES_SCOPE_LOCK, [postgresScopeLockKey(cancelScope)]);
          controller.abort();
          const blocked = async () =>
            (
              await blocker.query(
                'SELECT EXISTS(SELECT FROM pg_locks WHERE NOT granted AND $1=ANY(pg_blocking_pids(pid))) AS waiting',
                [pid]
              )
            ).rows[0].waiting;
          const deadline = Date.now() + 3000;
          while (!(await blocked()) && Date.now() < deadline) await delay(10);
          assert.ok(await blocked(), 'the native cancellation waits in PostgreSQL');
          assert.deepEqual((await inspectResearchTask(task)).run.rootUsage, done.run.rootUsage);
          assert.ok(
            await blocked(),
            'the independent read completed before cancellation committed'
          );
          await blocker.query('ROLLBACK');
          const cancelled = await pending;
          assert.equal(cancelled.run.status, 'cancelled');
          assert.equal(cancelled.publication, null);
          assert.deepEqual(cancelled.run.rootUsage, { model: 1, tool: 0 });
          const ledger = await inspectResearchCapacity(cancelTask);
          assert.deepEqual(
            ledger.requests.map(({ state }) => state),
            ['unknown']
          );
          assert.equal(dispatches, 1);
          assert.equal(waits.mock.callCount(), 0);
        } finally {
          controller.abort();
          await blocker.query('ROLLBACK');
          await pending.catch(() => {});
          waits.mock.restore();
        }
      }
    }
  );
}

test(
  'native reply uses the original Session and claim across yield, adoption and cold read',
  realDatabase,
  async (t) => {
    await mkdir('test-output', { recursive: true });
    const root = await mkdtemp(resolve('test-output/pg-runtime-prompt-'));
    const options = {
      directory: join(root, 'session'),
      profile: RESPONSE_PROFILE,
      postgres: { connectionString, workspace: randomUUID(), namespace: 'claim-response' }
    };
    let store = await openSession(options);
    t.after(async () => {
      store.close();
      await rm(root, { recursive: true, force: true });
    });
    let calls = 0,
      asks = 0,
      adoptions = 0,
      confirmed = 0,
      redirected = 0;
    const forbidden = () => {
      redirected++;
      assert.fail('native response changed writers or used a synchronous method');
    };
    function attempt(runId, missing) {
      let writer;
      const wrapped = {
        ...store,
        responseStatus: forbidden,
        responseHistory: forbidden,
        confirmResponse: forbidden,
        async confirmResponseAsync(...args) {
          assert.equal(this, wrapped);
          confirmed++;
          return store.confirmResponseAsync(...args);
        },
        async claimAsync(...args) {
          const claim = await store.claimAsync(...args);
          writer = {
            ...claim,
            askResponse: forbidden,
            adoptResponse: forbidden,
            async askResponseAsync(state) {
              assert.equal(this, writer);
              asks++;
              return claim.askResponseAsync(state);
            },
            async adoptResponseAsync(state) {
              assert.equal(this, writer);
              adoptions++;
              return claim.adoptResponseAsync(state);
            }
          };
          if (missing && missing in writer) writer[missing] = undefined;
          return writer;
        }
      };
      if (missing && missing in wrapped) wrapped[missing] = undefined;
      return run({
        question: 'Ask which plan.',
        ordinaryResponse: true,
        outputRoot: join(root, 'runs'),
        limits: { maxRounds: 3, maxTools: 2, timeoutMs: 30000 },
        gateway: {
          mode: 'fixture',
          async next({ messages }) {
            calls++;
            if (calls === 1) return proposal('ask', 'ask_response', { question: 'Which plan?' });
            assert.equal(messages.find((m) => m.role === 'tool')?.result.value.text, 'basic');
            return { kind: 'final', text: 'Selected basic.' };
          }
        },
        durable: {
          store: wrapped,
          runId,
          grantId: 'response-grant',
          bindings: {
            gateway: {
              mode: 'fixture',
              provider: 'local',
              protocol: 'fixture@1',
              model: 'response',
              version: '1'
            },
            plugins: [],
            adapters: [RESPONSE_BINDING]
          },
          onClaim() {
            wrapped.responseHistoryAsync = wrapped.confirmResponseAsync = forbidden;
            writer.askResponseAsync = writer.adoptResponseAsync = forbidden;
          }
        }
      });
    }
    for (const missing of [
      'askResponseAsync',
      'adoptResponseAsync',
      'responseHistoryAsync',
      'confirmResponseAsync'
    ]) {
      await assert.rejects(attempt(undefined, missing), { code: 'ASYNC_CHECKPOINT_UNAVAILABLE' });
    }
    assert.equal(calls, 0);
    const paused = await attempt();
    assert.equal(redirected, 0);
    assert.equal(paused.status, 'awaiting-response');
    const { runId, questionId } = paused;
    const input = { runId, questionId, responseId: 'original', text: 'basic' };
    const reply = await receiveExistingPostgresResponse({ ...options, input });
    assert.deepEqual(await receiveExistingPostgresResponse({ ...options, input }), reply);
    const done = await attempt(runId);
    assert.equal(done.status, 'completed', done.code);
    assert.equal(done.answer, 'Selected basic.');
    assert.deepEqual(done.rootUsage, { model: 2, tool: 1 });
    const beforeReopen = confirmed;
    store.close();
    store = await openSession(options);
    const reopened = await attempt(runId, 'responseHistoryAsync');
    assert.equal(reopened.answer, done.answer);
    assert.deepEqual(reopened.rootUsage, done.rootUsage);
    assert.equal(confirmed, beforeReopen + 1);
    assert.deepEqual(
      { calls, asks, adoptions, redirected },
      { calls: 2, asks: 1, adoptions: 1, redirected: 0 }
    );
  }
);

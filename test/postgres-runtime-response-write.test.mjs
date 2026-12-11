import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import pg from 'pg';
import {
  POSTGRES_SCOPE_LOCK,
  postgresOwnerScope,
  postgresScopeLockKey
} from '../src/postgres-owner-scope.mjs';
import { importProjectSources } from '../src/project-sources.mjs';
import {
  createResearchProject,
  inspectResearchTask,
  respondResearchTask,
  submitResearchTask,
  workResearchTask
} from '../src/research-project.mjs';

const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const realDatabase = {
  skip: !connectionString && 'requires a disposable PostgreSQL role',
  timeout: 25000
};
const proposal = (id, name, args) => ({ kind: 'calls', calls: [{ id, name, arguments: args }] });

for (const interaction of [false, true]) {
  test(
    `paused PostgreSQL project receives the same reply once and resumes (${interaction ? 'multi' : 'ordinary'})`,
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
      const paused = await workResearchTask({ ...task, gateway });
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
      const done = await workResearchTask({ ...task, gateway });
      assert.equal(done.workerStatus, 'settled');
      assert.equal(done.run.status, 'completed', done.run.snapshot.code);
      assert.equal(modelCalls, 4);
      const repeated = await workResearchTask({ ...task, gateway });
      assert.deepEqual(repeated.publication, done.publication);
      assert.deepEqual(repeated.run.rootUsage, done.run.rootUsage);
      assert.equal(modelCalls, 4);
      assert.deepEqual(await respondResearchTask(request), receipts[0]);
    }
  );
}

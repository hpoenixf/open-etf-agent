import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { syncBuiltinESMExports } from 'node:module';
import workers from 'node:worker_threads';
import pg from 'pg';
import { CLAIM_COMPARISON_METHOD } from '../src/child/runner.mts';
import {
  createResearchProject,
  submitResearchTask,
  workResearchTask,
  inspectResearchTask,
  inspectResearchControl,
  controlResearchTask,
  listResearchInteractions,
  inspectResearchInteraction,
  inspectResearchChildren,
  cancelResearchChild
} from '../src/research-project/project.mts';
import { importProjectSources } from '../src/research-project/sources.mts';
import { createNativeScheduledGenerator } from '../src/schedule-delivery/native.mjs';
import { occurrenceIdentity } from '../src/schedule-delivery/model.mjs';
import { openNativePostgresSession } from '../src/session/owner.mts';
import {
  POSTGRES_SCOPE_LOCK,
  postgresOwnerScope,
  postgresScopeLockKey
} from '../src/postgres/owner-scope.mts';

const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const enabled = { skip: !connectionString && 'requires disposable PostgreSQL', timeout: 15000 };

function usePG(t) {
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
}

function forbidBridge(t) {
  const wait = t.mock.method(Atomics, 'wait', () =>
    assert.fail('administration used Atomics.wait')
  );
  const Worker = workers.Worker;
  let attempts = 0;
  workers.Worker = class extends Worker {
    constructor(source, ...args) {
      if (String(source).endsWith('/postgres-client-worker.mjs')) {
        attempts++;
        assert.fail('administration constructed a PostgreSQL bridge Worker');
      }
      super(source, ...args);
    }
  };
  syncBuiltinESMExports();
  t.after(() => {
    workers.Worker = Worker;
    syncBuiltinESMExports();
    assert.equal(attempts, 0);
    assert.equal(wait.mock.callCount(), 0);
  });
}

async function workspace(t, profile = {}) {
  await mkdir('test-output', { recursive: true });
  const dir = await mkdtemp(resolve('test-output/pg-project-control-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const projectDir = join(dir, 'project'),
    source = join(dir, 'fixture.txt');
  await writeFile(source, 'Synthetic test only: planned runway is 12 weeks.');
  const project = await createResearchProject({
    directory: projectDir,
    config: {
      schemaVersion: 'research-project@1',
      gateway: { mode: 'fixture', provider: 'synthetic', protocol: 'fixture@1', model: 'none' },
      capabilities: ['report'],
      ...profile
    }
  });
  const { manifestSha256 } = await importProjectSources({ projectDir, files: [source] });
  const request = {
    projectDir,
    question: 'Read the synthetic runway note.',
    sourceManifestSha256: manifestSha256
  };
  return {
    project,
    request,
    async submit(runId) {
      const task = { projectDir, runId };
      await submitResearchTask({ ...request, runId });
      return task;
    }
  };
}

test(
  'PG Project control waits without blocking reads, preserves exact receipts and does not admit another Run',
  enabled,
  async (t) => {
    usePG(t);
    const f = await workspace(t),
      cancelled = await f.submit('cancel-old'),
      handoff = await f.submit('handoff-old'),
      untouched = await f.submit('untouched-old');
    forbidBridge(t);
    const connection = new pg.Client({ connectionString });
    await connection.connect();
    t.after(() => connection.end());
    const [{ pid }] = (await connection.query('SELECT pg_backend_pid() AS pid')).rows;
    const { run } = await inspectResearchTask(cancelled);
    const cancel = { ...cancelled, kind: 'revoke', controlId: 'first-revoke' };
    assert.equal(await inspectResearchControl(cancelled), null);
    await connection.query('BEGIN');
    let pending;
    try {
      await connection.query(POSTGRES_SCOPE_LOCK, [
        postgresScopeLockKey(
          postgresOwnerScope(
            { workspace: f.project.projectId, namespace: cancelled.runId },
            'session'
          )
        )
      ]);
      pending = controlResearchTask(cancel);
      pending.catch(() => {});
      let waiting = false;
      for (let tries = 0; tries < 75 && !waiting; tries++) {
        waiting = (
          await connection.query(
            'SELECT EXISTS(SELECT FROM pg_locks WHERE NOT granted AND $1=ANY(pg_blocking_pids(pid))) AS waiting',
            [pid]
          )
        ).rows[0].waiting;
        if (!waiting) await delay(10);
      }
      assert.ok(waiting, 'Project control did not reach the contended PG owner transaction');
      assert.equal(await inspectResearchControl(cancelled), null);
      assert.equal(await inspectResearchControl(untouched), null);
      assert.equal((await inspectResearchTask(cancelled)).run.status, 'active');
    } finally {
      await connection.query('ROLLBACK');
    }
    const receipt = await pending;
    assert.equal(receipt.kind, 'revoke');
    assert.equal(receipt.terminalStatus, 'cancelled');
    assert.deepEqual(receipt.rootUsage, run.rootUsage);
    assert.deepEqual(await inspectResearchControl(cancelled), receipt);
    assert.deepEqual(await controlResearchTask(cancel), receipt);
    await assert.rejects(controlResearchTask({ ...cancel, controlId: 'different-revoke' }), {
      code: 'CONTROL_CONFLICT'
    });

    const owner = await openNativePostgresSession({
      directory: join(handoff.projectDir, 'sessions', handoff.runId),
      existingOnly: true,
      postgres: { connectionString, namespace: handoff.runId, workspace: f.project.projectId },
      leaseMs: 30000
    });
    t.after(() => owner.close());
    const claim = await owner.claimAsync(handoff.runId, 'synthetic-writer');
    const transfer = {
      ...handoff,
      kind: 'continuation-handoff',
      controlId: 'transfer-once',
      targetRunId: 'not-admitted'
    };
    await assert.rejects(controlResearchTask(transfer), { code: 'CONTROL_LEASE_BUSY' });
    assert.equal(await inspectResearchControl(handoff), null);
    await claim.releaseAsync();
    const handedOff = await controlResearchTask(transfer);
    assert.equal(handedOff.targetRunId, transfer.targetRunId);
    assert.equal(handedOff.terminalStatus, 'cancelled');
    assert.deepEqual(await inspectResearchControl(handoff), handedOff);
    assert.deepEqual(await controlResearchTask(transfer), handedOff);
    await assert.rejects(controlResearchTask({ ...transfer, targetRunId: 'different-target' }), {
      code: 'CONTROL_CONFLICT'
    });
    await assert.rejects(
      inspectResearchTask({
        projectDir: handoff.projectDir,
        runId: transfer.targetRunId
      }),
      { code: 'ENOENT' }
    );
  }
);

test(
  'PG original profile keeps unmaterialized schedule and unsupported control errors without a Worker',
  enabled,
  async (t) => {
    usePG(t);
    const f = await workspace(t, { capabilities: ['report', 'schedule'] });
    const schedule = {
      workspaceId: f.project.projectId,
      taskId: 'future-test',
      revision: 1,
      definition: { question: f.request.question, timeZone: 'UTC', maxLatenessMs: 60000 }
    };
    const due = Date.now() + 60000;
    const item = { ...schedule, due, ...occurrenceIdentity(schedule, due) };
    const generator = createNativeScheduledGenerator({
      project: {
        workspaceId: f.project.projectId,
        projectId: f.project.projectId,
        projectDir: f.request.projectDir
      },
      resolveProject: async () => f.request
    });
    assert.equal((await generator.prepare(item)).status, 'prepared');
    forbidBridge(t);
    const task = { projectDir: f.request.projectDir, runId: item.runId };
    await assert.rejects(inspectResearchControl(task), { code: 'UNKNOWN_RUN' });
    await assert.rejects(controlResearchTask({ ...task, kind: 'revoke', controlId: 'test' }), {
      code: 'PROJECT_CONTROL_SCHEDULE_UNSUPPORTED'
    });
  }
);

test(
  'PG interaction inbox and already-native Child administration preserve identity without Workers',
  enabled,
  async (t) => {
    usePG(t);
    const legacy = await workspace(t, { capabilities: ['report', 'response'] });
    const modern = await workspace(t, {
      capabilities: ['report', 'response'],
      interaction: { schemaVersion: 'human-interaction@1' }
    });
    const children = await workspace(t, {
      capabilities: ['report', 'child'],
      childExecution: {
        schemaVersion: 'child-execution@2',
        maxChildren: 2,
        maxConcurrent: 2,
        methods: [CLAIM_COMPARISON_METHOD]
      }
    });
    const tasks = [await legacy.submit('response-v3'), await modern.submit('response-v6')];
    for (const task of tasks) {
      const result = await workResearchTask({
        ...task,
        checkpointAccess: 'postgres-async@1',
        gateway: {
          mode: 'fixture',
          async next() {
            return {
              kind: 'calls',
              calls: [
                {
                  id: 'ask-test',
                  name: 'ask_response',
                  arguments: { question: 'Read synthetic notes?' }
                }
              ]
            };
          }
        }
      });
      assert.equal(result.run.snapshot.phase, 'awaiting-response', result.run.snapshot.code);
    }
    const parent = await children.submit('native-child-parent');
    forbidBridge(t);
    for (const task of tasks) {
      const inbox = await listResearchInteractions(task);
      assert.equal(inbox.items.length, 1);
      assert.equal(inbox.items[0].state, 'awaiting-response');
      const questionId = inbox.items[0].questionId;
      assert.equal(
        (await inspectResearchInteraction({ ...task, questionId })).questionId,
        questionId
      );
      await assert.rejects(inspectResearchInteraction({ ...task, questionId: 'not-my-question' }), {
        code: 'UNKNOWN_QUESTION'
      });
    }
    const view = await inspectResearchChildren(parent);
    assert.deepEqual(view.items, []);
    await assert.rejects(cancelResearchChild({ ...parent, childRunId: parent.runId }), {
      code: 'CHILD_CANCEL_SCOPE_MISMATCH'
    });
    assert.deepEqual(await inspectResearchChildren(parent), view);
  }
);

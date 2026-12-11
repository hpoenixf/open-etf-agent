import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { SCHEDULE_PROFILE, scheduleRunId } from '../src/schedule.mjs';
import {
  createResearchProject,
  submitResearchTask,
  cancelResearchTask,
  inspectResearchTask,
  inspectResearchScheduledTask,
  materializeResearchScheduledTask
} from '../src/research-project.mjs';
import { importProjectSources } from '../src/project-sources.mjs';
import { createNativeScheduledGenerator } from '../src/schedule-delivery/native.mjs';
import { occurrenceIdentity } from '../src/schedule-delivery/model.mjs';
import { withPostgresDispatchProof } from '../src/postgres-async-transaction.mjs';
import { cancelWithPostgresSessionOwner } from '../src/postgres-rows.mjs';
import { cancelExistingPostgresSession, openSession } from '../src/session.mjs';
import {
  POSTGRES_SCOPE_LOCK,
  postgresOwnerScope,
  postgresScopeLockKey
} from '../src/postgres-owner-scope.mjs';

const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const realDatabase = {
  skip: !connectionString && 'requires a disposable PostgreSQL role',
  timeout: 30000
};

function selectStore(t, runtimeStore) {
  for (const [key, value] of Object.entries({
    OPEN_ETF_AGENT_RUNTIME_STORE: runtimeStore,
    OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: runtimeStore ? connectionString : undefined
  })) {
    const old = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
  }
}

async function projectFixture(t, scheduled = false) {
  const root = await mkdtemp(join(tmpdir(), 'pg-native-cancel-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const projectDir = join(root, 'project');
  const project = await createResearchProject({
    directory: projectDir,
    config: {
      schemaVersion: 'research-project@1',
      gateway: { mode: 'fixture', provider: 'test', protocol: 'fixture@1', model: 'offline' },
      capabilities: scheduled ? ['report', 'schedule'] : ['report']
    }
  });
  const file = join(root, 'source.md');
  await writeFile(file, 'Synthetic fixture for an unstarted research task.');
  const { manifestSha256: sourceManifestSha256 } = await importProjectSources({
    projectDir,
    files: [file]
  });
  const request = { projectDir, sourceManifestSha256, question: 'Summarize the fixture.' };
  return { request, projectDir, project };
}

const exec = promisify(execFile);
async function coldInspect(projectDir, kind, runId) {
  const cli = fileURLToPath(new URL('../src/research-cli.mjs', import.meta.url));
  const { stdout } = await exec(
    process.execPath,
    [cli, kind, 'inspect', '--run', runId, '--project', projectDir],
    { timeout: 10000 }
  );
  return JSON.parse(stdout);
}

function checkColdRun(actual, expected) {
  if (!expected) return assert.equal(actual, null);
  for (const key of [
    'runId',
    'rootId',
    'parentRunId',
    'status',
    'rootStatus',
    'rootUsage',
    'directory'
  ])
    assert.deepEqual(actual[key], expected[key]);
}

function nativeItem(workspaceId, taskId, due) {
  const task = {
    workspaceId,
    taskId,
    revision: 1,
    definition: { question: 'Summarize the fixture.', timeZone: 'UTC', maxLatenessMs: 60000 }
  };
  return { ...task, due, ...occurrenceIdentity(task, due) };
}

test(
  'default project and background delivery cancellation write and reopen without synchronous PostgreSQL waits',
  realDatabase,
  async (t) => {
    selectStore(t, 'postgres');
    const cold = await projectFixture(t);
    const ordinary = { projectDir: cold.projectDir, runId: 'ordinary' };
    await submitResearchTask({ ...cold.request, runId: ordinary.runId });
    const { request, projectDir, project } = await projectFixture(t, true);
    const generator = createNativeScheduledGenerator({ resolveProject: async () => request });
    const pending = nativeItem(project.projectId, 'pending', Date.now() + 60000);
    const due = nativeItem(project.projectId, 'materialized', Date.now() + 3000);
    for (const item of [pending, due])
      assert.equal((await generator.prepare(item)).status, 'prepared');
    await delay(Math.max(0, due.due - Date.now() + 10));
    const materialized = await materializeResearchScheduledTask({ projectDir, runId: due.runId });
    assert.ok(materialized.runId);

    const actualWait = Atomics.wait;
    const waits = t.mock.method(Atomics, 'wait', (...args) => actualWait(...args));
    const counts = [];
    const measure = async (work) => {
      const before = waits.mock.callCount();
      const value = await work();
      counts.push(waits.mock.callCount() - before);
      return value;
    };
    const first = await measure(() => cancelResearchTask(ordinary));
    assert.equal(first.status, 'cancelled');
    assert.deepEqual((await inspectResearchTask(ordinary)).run, first);
    checkColdRun((await coldInspect(ordinary.projectDir, 'run', ordinary.runId)).run, first);
    assert.deepEqual(await measure(() => cancelResearchTask(ordinary)), first);
    for (const item of [pending, due]) {
      assert.deepEqual(await measure(() => generator.cancel(item)), { status: 'cancelled' });
      const state = await inspectResearchScheduledTask({ projectDir, runId: item.runId });
      assert.equal(state.schedule.state, 'cancelled');
      const cold = await coldInspect(projectDir, 'schedule', item.runId);
      assert.deepEqual(cold.schedule, state.schedule);
      checkColdRun(cold.run, state.run);
      if (item === due) {
        assert.equal(state.run.runId, materialized.runId);
        assert.equal(state.run.status, 'cancelled');
      } else assert.equal(state.run, null);
      assert.deepEqual(await measure(() => generator.cancel(item)), { status: 'cancelled' });
      assert.deepEqual(
        await inspectResearchScheduledTask({ projectDir, runId: item.runId }),
        state
      );
    }
    t.diagnostic(
      'Atomics.wait counts for ordinary, pending and materialized cancellation, first and duplicate: ' +
        JSON.stringify(counts)
    );
    assert.deepEqual(counts, [0, 0, 0, 0, 0, 0]);
  }
);

function alternateLocalConnection(binding) {
  const url = new URL(binding.connectionString);
  url.searchParams.set('application_name', 'cancellation-test-alias');
  return { ...binding, connectionString: url.href };
}

function sessionOptions(projectDir, projectId, runId, extra = {}) {
  return {
    directory: join(projectDir, 'sessions', runId),
    postgres: { connectionString, workspace: projectId, namespace: runId },
    existingOnly: true,
    ...extra
  };
}

async function holdSessionLock(t, binding) {
  const blocker = new pg.Client({ connectionString, connectionTimeoutMillis: 3000 });
  await blocker.connect();
  t.after(() => blocker.end());
  await blocker.query('BEGIN');
  await blocker.query(POSTGRES_SCOPE_LOCK, [
    postgresScopeLockKey(postgresOwnerScope(binding, 'session'))
  ]);
  const {
    rows: [{ pid }]
  } = await blocker.query('SELECT pg_backend_pid() AS pid');
  let locked = true;
  return {
    async waitForBlockedWriter() {
      const deadline = Date.now() + 4000;
      do {
        const {
          rows: [{ waiting }]
        } = await blocker.query(
          'SELECT EXISTS(SELECT FROM pg_locks WHERE NOT granted AND $1 = ANY(pg_blocking_pids(pid))) AS waiting',
          [pid]
        );
        if (waiting) return;
        await delay(10);
      } while (Date.now() < deadline);
      assert.fail('expected a transaction waiting for the held Session advisory lock');
    },
    async unlock() {
      if (locked) {
        await blocker.query('ROLLBACK');
        locked = false;
      }
    }
  };
}

test(
  'default cancellation under a real lock admits readers and fences a later local writer',
  realDatabase,
  async (t) => {
    selectStore(t, 'postgres');
    const { request, projectDir, project } = await projectFixture(t);
    const runId = 'lock-owner',
      other = 'independent';
    for (const id of [runId, other]) await submitResearchTask({ ...request, runId: id });
    const options = sessionOptions(projectDir, project.projectId, runId);
    const lock = await holdSessionLock(t, options.postgres);
    const waits = t.mock.method(Atomics, 'wait', () => {
      throw new Error('synchronous wait during default cancellation');
    });
    let opener, writer, reader, cancelling;
    try {
      cancelling = cancelResearchTask({ projectDir, runId });
      cancelling.catch(() => {});
      await lock.waitForBlockedWriter();
      let opened = false;
      opener = openSession({
        ...options,
        postgres: alternateLocalConnection(options.postgres)
      }).then((store) => {
        opened = true;
        return store;
      });
      opener.catch(() => {});
      reader = await openSession({ ...options, readOnly: true });
      assert.equal((await reader.inspectAsync(runId)).status, 'active');
      assert.equal((await inspectResearchTask({ projectDir, runId: other })).run.status, 'active');
      assert.equal(opened, false);
      await lock.unlock();
      const final = await cancelling;
      writer = await opener;
      await assert.rejects(writer.claimAsync(runId, 'late-worker'), { code: 'RUN_CANCELLED' });
      assert.deepEqual(await writer.inspectAsync(runId), final);
      assert.equal(final.fence, 0);
      assert.deepEqual(final.rootUsage, { model: 0, tool: 0 });
      assert.equal(waits.mock.callCount(), 0);
    } finally {
      await lock.unlock();
      await cancelling?.catch(() => {});
      (writer ?? (await opener?.catch(() => undefined)))?.close();
      reader?.close();
      waits.mock.restore();
    }
  }
);

test(
  'default cancellation preserves a live old owner reservation and can use the native path after it closes',
  realDatabase,
  async (t) => {
    selectStore(t, 'postgres');
    const { request, projectDir, project } = await projectFixture(t);
    const runId = 'active-reservation';
    await submitResearchTask({ ...request, runId });
    const options = sessionOptions(projectDir, project.projectId, runId);
    const owner = await openSession(options);
    let final;
    try {
      const claim = await owner.claimAsync(runId, 'worker');
      const state = await claim.readAsync();
      const debited = await claim.reserveAsync('model', {
        ...state.snapshot,
        phase: 'model-reserved',
        rounds: 1
      });
      const actualWait = Atomics.wait;
      const measured = t.mock.method(Atomics, 'wait', (...args) => actualWait(...args));
      try {
        final = await cancelResearchTask({ projectDir, runId });
      } finally {
        t.diagnostic(
          'Atomics.wait count for cancellation with a live compatible writer: ' +
            measured.mock.callCount()
        );
        measured.mock.restore();
      }
      assert.equal(final.status, 'cancelled');
      assert.equal(final.fence, claim.fence);
      assert.equal(final.owner, null);
      assert.equal(final.leaseUntil, 0);
      assert.equal(final.snapshot.gatewayOutcome, 'unknown');
      assert.deepEqual(final.rootUsage, debited.rootUsage);
      assert.equal(final.rootUsage.model, 1);
      await assert.rejects(claim.renewAsync(), { code: 'RUN_CANCELLED' });
    } finally {
      owner.close();
    }
    const waits = t.mock.method(Atomics, 'wait', () => {
      throw new Error('stale local writer registration');
    });
    await assert.rejects(openSession({ ...options, profile: SCHEDULE_PROFILE }), {
      code: 'POSTGRES_PROFILE_MISMATCH'
    });
    assert.deepEqual(await cancelResearchTask({ projectDir, runId }), final);
    assert.equal(waits.mock.callCount(), 0);
  }
);

test(
  'a materialized PostgreSQL occurrence claims and renews under the original fence and rejects the expired owner',
  realDatabase,
  async (t) => {
    selectStore(t, 'postgres');
    const { request, projectDir, project } = await projectFixture(t, true);
    const item = nativeItem(project.projectId, 'lease', Date.now() + 2300);
    const generator = createNativeScheduledGenerator({ resolveProject: async () => request });
    assert.equal((await generator.prepare(item)).status, 'prepared');
    let clock = Date.now();
    const options = sessionOptions(projectDir, project.projectId, item.runId, {
      profile: SCHEDULE_PROFILE,
      clock: () => clock,
      leaseMs: 30000
    });
    const owner = await openSession(options);
    let claiming;
    try {
      const scheduledId = scheduleRunId(item.schedule);
      await assert.rejects(owner.claimAsync(scheduledId, 'too-early'), { code: 'UNKNOWN_RUN' });
      await delay(Math.max(0, item.due - Date.now() + 10));
      const occurrence = await materializeResearchScheduledTask({ projectDir, runId: item.runId });
      assert.equal(occurrence.runId, scheduledId);
      const lock = await holdSessionLock(t, options.postgres);
      const waits = t.mock.method(Atomics, 'wait', () => {
        throw new Error('bridge used for scheduled lease');
      });
      try {
        claiming = owner.claimAsync(scheduledId, 'first');
        claiming.catch(() => {});
        await lock.waitForBlockedWriter();
        const unlockedRead = await owner.inspectAsync(scheduledId);
        assert.equal(unlockedRead.owner, null);
        assert.equal(unlockedRead.fence, 0);
        await lock.unlock();
        const first = await claiming;
        clock += 100;
        assert.equal(await first.renewAsync(), clock + 30000);
        await assert.rejects(owner.claimAsync(scheduledId, 'early-successor'), {
          code: 'LEASE_BUSY'
        });
        clock += 30001;
        const second = await owner.claimAsync(scheduledId, 'second');
        assert.equal(second.fence, first.fence + 1);
        await assert.rejects(first.renewAsync(), { code: 'STALE_WRITER' });
        assert.equal((await second.readAsync()).owner, 'second');
        assert.equal(await second.releaseAsync(), true);
        const saved = await owner.inspectAsync(scheduledId);
        assert.equal(saved.leaseUntil, 0);
        assert.deepEqual(saved.rootUsage, { model: 0, tool: 0 });
        assert.equal(waits.mock.callCount(), 0);
      } finally {
        await lock.unlock();
        await claiming?.catch(() => {});
        waits.mock.restore();
      }
    } finally {
      owner.close();
    }
    const reopened = await inspectResearchScheduledTask({ projectDir, runId: item.runId });
    assert.equal(reopened.schedule.state, 'materialized');
    assert.equal(reopened.run.fence, 2);
    // The owner checks the target after applying the schedule effects. A wrong
    // target must roll back both the occurrence and its materialized root.
    await assert.rejects(
      cancelExistingPostgresSession({
        ...options,
        runId: 'wrong-target',
        reference: reopened.schedule.reference
      }),
      { code: 'SCHEDULE_BINDING_MISMATCH' }
    );
    assert.deepEqual(
      await inspectResearchScheduledTask({ projectDir, runId: item.runId }),
      reopened
    );
  }
);

test('the SQLite default path keeps local cancellation and its synchronous claim contract', async (t) => {
  selectStore(t, undefined);
  const { request, projectDir } = await projectFixture(t);
  const runId = 'sqlite';
  await submitResearchTask({ ...request, runId });
  const local = await openSession({
    directory: join(projectDir, 'sessions', runId),
    existingOnly: true
  });
  try {
    assert.equal(local.claimAsync, undefined);
    const claim = local.claim(runId, 'local-worker');
    assert.equal(typeof claim.renew(), 'number');
    const cancelled = await cancelResearchTask({ projectDir, runId });
    assert.equal(cancelled.fence, claim.fence);
    assert.equal(cancelled.leaseUntil, 0);
    assert.throws(() => claim.renew(), { code: 'RUN_CANCELLED' });
    assert.deepEqual((await inspectResearchTask({ projectDir, runId })).run, cancelled);
  } finally {
    local.close();
  }
});

test(
  'an existing scheduled writer waits for a paired PostgreSQL dispatch proof even through a connection alias',
  realDatabase,
  async (t) => {
    selectStore(t, 'postgres');
    const { request, projectDir, project } = await projectFixture(t, true);
    const item = nativeItem(project.projectId, 'mixed-writer', Date.now() + 60000);
    const generator = createNativeScheduledGenerator({ resolveProject: async () => request });
    assert.equal((await generator.prepare(item)).status, 'prepared');
    const { schedule } = await inspectResearchScheduledTask({ projectDir, runId: item.runId });
    const options = sessionOptions(projectDir, project.projectId, item.runId, {
      profile: SCHEDULE_PROFILE
    });
    const owner = await openSession(options);
    const entered = Promise.withResolvers(),
      finish = Promise.withResolvers();
    let proof,
      cancelling,
      wrote = false,
      allowWrite = false;
    try {
      proof = withPostgresDispatchProof(
        options.postgres,
        { ...options.postgres, namespace: 'synthetic-admission' },
        async (tx) => (await tx.query('SELECT kind FROM owner_bindings')).rows[0].kind,
        async (tx, kind) => {
          assert.equal(kind, 'session');
          await tx.query('SELECT 1');
          entered.resolve();
          await finish.promise;
        }
      );
      await Promise.race([entered.promise, proof]);
      cancelling = cancelWithPostgresSessionOwner(
        alternateLocalConnection(options.postgres),
        false,
        () => assert.fail('the open legacy writer owns this scope'),
        () => {
          assert.equal(
            allowWrite,
            true,
            'the native dispatch transaction must finish before the local write'
          );
          wrote = true;
          return owner.cancelSchedule(schedule.reference);
        }
      );
      cancelling.catch(() => {});
      assert.equal(
        (await inspectResearchScheduledTask({ projectDir, runId: item.runId })).schedule.state,
        'confirmed'
      );
      assert.equal(wrote, false);
      allowWrite = true;
      finish.resolve();
      await proof;
      assert.equal((await cancelling).state, 'cancelled');
      assert.equal(
        (await inspectResearchScheduledTask({ projectDir, runId: item.runId })).schedule.state,
        'cancelled'
      );
    } finally {
      finish.resolve();
      await proof?.catch(() => {});
      await cancelling?.catch(() => {});
      owner.close();
    }
  }
);

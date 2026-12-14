import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { openSession } from '../src/session/owner.mts';
import { postgresOwnerScope } from '../src/postgres/owner-scope.mts';

const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;
test(
  'child creation holds the Session turn through commit while its native parent heartbeat and other Session remain responsive',
  {
    skip: !connectionString && 'requires a disposable PostgreSQL role',
    timeout: 30000
  },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'pg-child-heartbeat-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const binding = { connectionString, workspace: randomUUID(), namespace: 'handoff' };
    const otherBinding = { ...binding, namespace: 'independent' };
    let clock = 100;
    const opts = { directory, clock: () => clock, leaseMs: 30000 };
    const owner = await openSession({ ...opts, postgres: binding });
    t.after(() => owner.close());
    const other = await openSession({ ...opts, postgres: otherBinding });
    t.after(() => other.close());
    const blocker = new pg.Client({ connectionString });
    await blocker.connect();
    t.after(() => blocker.end());
    const definition = {
      question: 'Synthetic handoff.',
      grantId: 'grant',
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
      rootLimits: { model: 3, tool: 3 },
      deadlineAt: 60000,
      config: {}
    };
    const snapshot = { schemaVersion: 'runtime-checkpoint@1', phase: 'ready' };
    const input = { directory, definition, snapshot };
    await owner.createAsync({ ...input, runId: 'parent' });
    await other.createAsync({ ...input, runId: 'other' });
    const parent = await owner.claimAsync('parent', 'worker');
    const childInput = {
      ...input,
      runId: 'child',
      parentRunId: 'parent',
      parentClaim: { owner: parent.owner, fence: parent.fence },
      definition: { ...definition, config: { taskId: 'handoff' } }
    };
    let child, renewing;
    const outcome = (p) =>
      p.then(
        (value) => ({ value }),
        (error) => ({ code: error.code ?? error.name })
      );
    try {
      await blocker.query('BEGIN');
      await blocker.query("SELECT set_config('open_etf_runtime.scope',$1,true)", [
        postgresOwnerScope(binding, 'session')
      ]);
      // Child INSERT must take an FK key-share on this row. The heartbeat
      // updates runs, not roots, so this lock only stalls the child itself.
      const held = await blocker.query(
        'SELECT root_id FROM open_etf_runtime.roots WHERE root_id=$1 FOR UPDATE',
        ['parent']
      );
      assert.equal(held.rowCount, 1);
      const {
        rows: [{ pid }]
      } = await blocker.query('SELECT pg_backend_pid() AS pid');
      child = outcome(owner.createAsync(childInput));
      const isWaiting = async () =>
        (
          await blocker.query(
            `
      SELECT EXISTS (
        SELECT FROM pg_locks wait JOIN pg_locks owned USING(pid)
        WHERE NOT wait.granted AND owned.granted AND owned.locktype='advisory'
        AND $1 = ANY(pg_blocking_pids(wait.pid))
      ) AS waiting`,
            [pid]
          )
        ).rows[0].waiting;
      const deadline = Date.now() + 3000;
      while (!(await isWaiting()) && Date.now() < deadline) await delay(10);
      assert.equal(await isWaiting(), true, 'child has the owner lock and waits at its FK');
      clock = 200;
      const actualWait = Atomics.wait;
      const waits = t.mock.method(Atomics, 'wait', (...args) => actualWait(...args));
      let otherState, stillWaiting, waitCount;
      try {
        const start = performance.now();
        renewing = outcome(parent.renewAsync());
        otherState = await outcome(other.inspectAsync('other'));
        stillWaiting = await isWaiting();
        waitCount = waits.mock.callCount();
        t.diagnostic(
          'Independent read ms=' +
            Math.round(performance.now() - start) +
            '; unrelated read=' +
            (otherState.code ?? otherState.value?.status) +
            '; child still owns lock=' +
            stillWaiting +
            '; synchronous waits before release=' +
            waitCount
        );
      } finally {
        waits.mock.restore();
      }
      await blocker.query('ROLLBACK');
      const created = await child,
        renewed = await renewing;
      t.diagnostic(
        'Child=' + (created.code ?? 'committed') + '; heartbeat=' + (renewed.code ?? 'renewed')
      );
      assert.equal(otherState.value?.status, 'active', otherState.code);
      assert.equal(stillWaiting, true);
      assert.equal(waitCount, 0, 'the parent must not enter the bridge before child commit');
      assert.equal(created.value?.parentRunId, 'parent');
      assert.equal(renewed.value, 30200);
      const reread = await owner.inspectAsync('parent');
      assert.equal(reread.fence, parent.fence);
      assert.equal(reread.leaseUntil, 30200);
      assert.deepEqual(reread.rootUsage, { model: 0, tool: 0 });
      assert.deepEqual(await owner.inspectAsync('child'), created.value);
      // A rejected create must release the turn and must not create another child.
      await assert.rejects(owner.createAsync(childInput), { code: 'RUN_EXISTS' });
      assert.equal(await parent.renewAsync(), 30200);
    } finally {
      await blocker.query('ROLLBACK');
      await child;
      await renewing;
    }
  }
);

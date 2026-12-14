import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import workers from 'node:worker_threads';
import { syncBuiltinESMExports } from 'node:module';
import pg from 'pg';
import { startLocalGui } from '../src/gui-host/server.mts';
import { inspectResearchCapacity, inspectResearchTask } from '../src/research-project/project.mts';
import {
  OPENCODE_GO_CURRENT_ENDPOINT,
  OPENCODE_GO_OWNER_PROVIDER
} from '../src/providers/chat.mts';
import {
  POSTGRES_SCOPE_LOCK,
  postgresOwnerScope,
  postgresScopeLockKey
} from '../src/postgres/owner-scope.mts';

const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const enabled = {
  skip: !connectionString && 'requires a disposable PostgreSQL role',
  timeout: 35000
};

async function until(read, accept, label) {
  for (let i = 0; i < 120; i++) {
    const value = await read();
    if (accept(value)) return value;
    await delay(25);
  }
  assert.fail(label);
}

test(
  'default online Owner GUI keeps claim, checkpoints, renewal, publication and cancel off the bridge',
  enabled,
  async (t) => {
    const output = resolve('test-output');
    await mkdir(output, { recursive: true });
    const projectDir = await mkdtemp(join(output, 'pg-owner-default-'));
    const previous = {
      OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL,
      OPEN_ETF_AGENT_RUNTIME_STORE: process.env.OPEN_ETF_AGENT_RUNTIME_STORE
    };
    Object.assign(process.env, {
      OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: connectionString,
      OPEN_ETF_AGENT_RUNTIME_STORE: 'postgres'
    });

    const entered = Promise.withResolvers();
    const pendingCancel = Promise.withResolvers();
    const continueModel = Promise.withResolvers();
    const answer = 'Synthetic Owner answer; no external model was called.';
    let calls = 0;
    const options = {
      projectDir,
      processRole: 'web',
      env: { ETF_GUI_PROVIDER_KEY: 'fixture-only', ETF_GUI_CONCURRENT_ADMISSION: '1' },
      liveConfig: {
        gateway: {
          endpoint: OPENCODE_GO_CURRENT_ENDPOINT,
          provider: OPENCODE_GO_OWNER_PROVIDER,
          model: 'glm-5.3-flash',
          apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
        },
        limits: { model: 4, tool: 4, maxRounds: 4, maxTools: 4, timeoutMs: 30000 }
      },
      async fetchImpl(url, req) {
        assert.equal(String(url), OPENCODE_GO_CURRENT_ENDPOINT);
        calls++;
        const messages = JSON.parse(req.body).messages;
        const question = messages.filter((m) => m.role === 'user').at(-1).content;
        if (question.includes('wait-for-renewal')) {
          entered.resolve();
          await continueModel.promise;
        } else if (question.includes('wait-for-cancel')) {
          pendingCancel.resolve();
          await new Promise((resolve, reject) => {
            if (req.signal.aborted) reject(req.signal.reason);
            else
              req.signal.addEventListener('abort', () => reject(req.signal.reason), { once: true });
          });
        }
        return Response.json({
          choices: [{ message: { role: 'assistant', content: answer }, finish_reason: 'stop' }]
        });
      }
    };
    const blocker = new pg.Client({ connectionString });
    const wait = Atomics.wait;
    const OriginalWorker = workers.Worker;
    let legacyWorkers = 0;
    workers.Worker = class extends OriginalWorker {
      constructor(source, ...args) {
        if (String(source).endsWith('/postgres-client-worker.mjs')) {
          legacyWorkers++;
          assert.fail('default Session or Admission tried to construct a legacy PostgreSQL Worker');
        }
        super(source, ...args);
      }
    };
    syncBuiltinESMExports();
    t.after(() => {
      workers.Worker = OriginalWorker;
      syncBuiltinESMExports();
      assert.equal(legacyWorkers, 0);
    });
    let server;
    t.after(async () => {
      continueModel.resolve();
      try {
        await blocker.end();
        await server?.close();
      } finally {
        for (const [name, value] of Object.entries(previous)) {
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
        await rm(projectDir, { recursive: true, force: true });
      }
    });
    await blocker.connect();
    const [{ pid }] = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows;
    server = await startLocalGui(options);
    assert.equal(server.mode, 'live-research');
    const send = async (path, expectedStatus, body) => {
      const init =
        body === undefined
          ? {}
          : {
              method: 'POST',
              headers: { origin: server.origin, 'content-type': 'application/json' },
              body: JSON.stringify(body)
            };
      const response = await fetch(server.origin + path, {
        ...init,
        signal: AbortSignal.timeout(5000)
      });
      assert.equal(response.status, expectedStatus);
      return response.json();
    };
    const workspace = await send('/api/workspace', 200);
    const create = async () =>
      '/api/conversations/' + (await send('/api/conversations', 201, {})).id;
    const submit = (path, question) =>
      send(path + '/messages', 202, { messageId: question, question, researchDepth: 'standard' });
    const history = async (path) => (await send(path, 200)).messages[0];
    const settled = (path) =>
      until(
        () => history(path),
        (turn) =>
          Boolean(
            turn && !turn.working && ['completed', 'cancelled', 'failed'].includes(turn.status)
          ),
        'Owner model fixture did not settle'
      );

    let guarded = false;
    const failures = [];
    const bridge = t.mock.method(Atomics, 'wait', (...args) => {
      if (guarded) {
        failures.push(new Error('Owner bridge').stack.split('\n').slice(1, 5).join('\n'));
        assert.fail('the default Owner path used the synchronous bridge');
      }
      return wait(...args);
    });
    const interval = globalThis.setInterval;
    const timer = t.mock.method(globalThis, 'setInterval', (f, ms, ...args) =>
      interval(f, guarded && ms === 10000 ? 75 : ms, ...args)
    );
    const query = pg.Client.prototype.query;
    let renewals = 0,
      claims = 0,
      checkpoints = 0,
      ackLost = 0,
      targetRun;
    const terminalWriters = new WeakSet();
    const seen = t.mock.method(pg.Client.prototype, 'query', function (sql, ...args) {
      if (guarded && typeof sql === 'string') {
        if (sql.startsWith('UPDATE runs SET lease_until=')) renewals++;
        if (sql.startsWith('UPDATE runs SET owner=$1,fence=fence+1')) claims++;
        if (sql.startsWith('UPDATE runs SET snapshot=$1 WHERE run_id=')) checkpoints++;
      }
      if (
        targetRun &&
        args[0]?.[2] === targetRun &&
        sql ===
          'UPDATE runs SET snapshot=$1,status=$2,owner=NULL,lease_until=0 WHERE run_id=$3 RETURNING *'
      )
        terminalWriters.add(this);
      const result = query.call(this, sql, ...args);
      if (sql === 'COMMIT' && terminalWriters.delete(this)) {
        ackLost++;
        return result.then(() => {
          throw new Error('fixture terminal receipt lost after actual COMMIT');
        });
      }
      return result;
    });
    const take = async (runId) => {
      await blocker.query('BEGIN');
      await blocker.query(POSTGRES_SCOPE_LOCK, [
        postgresScopeLockKey(
          postgresOwnerScope({ workspace: workspace.projectId, namespace: runId }, 'session')
        )
      ]);
    };
    const blocked = async () =>
      (
        await blocker.query(
          'SELECT EXISTS(SELECT FROM pg_locks WHERE NOT granted AND $1=ANY(pg_blocking_pids(pid))) AS waiting',
          [pid]
        )
      ).rows[0].waiting;
    let releaseGuardCount;
    try {
      guarded = true;
      const guardCount = bridge.mock.callCount();
      const independent = await create();
      await submit(independent, 'independent-history');
      const original = await settled(independent);
      assert.equal(original.status, 'completed', original.code);

      const first = await create();
      const response = await submit(first, 'wait-for-renewal');
      targetRun = response.runId;
      await Promise.race([
        entered.promise,
        delay(3000).then(() => assert.fail('did not dispatch deterministic Owner model'))
      ]);
      await take(response.runId);
      await until(blocked, Boolean, 'the default native heartbeat did not wait in PostgreSQL');
      assert.deepEqual(await history(independent), original);
      assert.ok(await blocked(), 'HTTP history completed while the Session lock was still held');
      await blocker.query('ROLLBACK');
      await until(
        () => renewals,
        (count) => count > 0,
        'native lease renewal did not commit'
      );
      continueModel.resolve();
      const completed = await settled(first);
      assert.equal(completed.status, 'completed', completed.code);
      assert.equal(completed.output.answer, answer);
      assert.equal(ackLost, 1);
      const prior = await inspectResearchCapacity({ projectDir, runId: response.runId });
      assert.deepEqual(
        prior.requests.map(({ state }) => state),
        ['completed']
      );

      const cancelled = await create();
      const pending = await submit(cancelled, 'wait-for-cancel');
      await Promise.race([
        pendingCancel.promise,
        delay(3000).then(() => assert.fail('did not dispatch cancellation fixture'))
      ]);
      await take(pending.runId);
      const cancel = send(cancelled + '/messages/wait-for-cancel/cancel', 200, {});
      await until(blocked, Boolean, 'Owner cancellation/heartbeat did not wait in PostgreSQL');
      assert.deepEqual(await history(independent), original);
      assert.ok(await blocked(), 'HTTP history completed before the blocked write');
      await blocker.query('ROLLBACK');
      assert.equal((await cancel).status, 'cancelled');
      const state = (await inspectResearchTask({ projectDir, runId: pending.runId })).run;
      assert.equal(state.owner, null);
      assert.equal(state.leaseUntil, 0);
      assert.deepEqual(state.rootUsage, { model: 1, tool: 0 });
      assert.equal(state.snapshot.gatewayOutcome, 'unknown');
      assert.ok(claims >= 3);
      assert.ok(checkpoints >= 3);

      // The cancellation already owns its persisted fence; terminating the host
      // must not dispatch an unknown call or republish the separate settled one.
      await server.close();
      server = await startLocalGui(options);
      assert.deepEqual(await history(first), completed);
      assert.deepEqual(await inspectResearchCapacity({ projectDir, runId: response.runId }), prior);
      assert.equal((await history(cancelled)).status, 'cancelled');
      assert.equal(calls, 3);
      releaseGuardCount = bridge.mock.callCount() - guardCount;
    } finally {
      await blocker.query('ROLLBACK').catch(() => {});
      guarded = false;
      timer.mock.restore();
      seen.mock.restore();
      bridge.mock.restore();
      assert.deepEqual(failures, []);
    }
    assert.equal(releaseGuardCount, 0);
  }
);

import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import pg from 'pg';
import { CLAIM_COMPARISON_METHOD } from '../src/child.mjs';
import { POSTGRES_SCOPE_LOCK } from '../src/postgres-owner-scope.mjs';
import { importProjectSources } from '../src/project-sources.mjs';
import { openSession } from '../src/session.mjs';
import {
  cancelResearchChild,
  cancelResearchTask,
  createResearchProject,
  inspectResearchCapacity,
  inspectResearchChildren,
  inspectResearchProject,
  inspectResearchTask,
  readResearchOutput,
  submitResearchTask,
  workResearchTask
} from '../src/research-project.mjs';

const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const enabled = { skip: !connectionString && 'requires disposable PostgreSQL', timeout: 30000 };
const call = (id, name, args) => ({ kind: 'calls', calls: [{ id, name, arguments: args }] });
const final = (text) => ({ kind: 'final', text });
const blocked = async (client, pid) =>
  (
    await client.query(
      'SELECT EXISTS(SELECT FROM pg_locks WHERE NOT granted AND $1=ANY(pg_blocking_pids(pid))) AS waiting',
      [pid]
    )
  ).rows[0].waiting;
async function until(fn, message) {
  for (let i = 0; i < 120; i++) {
    if (await fn()) return;
    await delay(25);
  }
  assert.fail(message);
}

async function workspace(t) {
  await mkdir('test-output', { recursive: true });
  const dir = await mkdtemp(resolve('test-output/pg-child-native-'));
  const old = {
    OPEN_ETF_AGENT_RUNTIME_STORE: process.env.OPEN_ETF_AGENT_RUNTIME_STORE,
    OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL
  };
  process.env.OPEN_ETF_AGENT_RUNTIME_STORE = 'postgres';
  process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL = connectionString;
  t.after(async () => {
    for (const [key, val] of Object.entries(old)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
    await rm(dir, { recursive: true, force: true });
  });
  const projectDir = join(dir, 'project');
  const md = join(dir, 'source.md');
  await writeFile(md, 'Synthetic observation: 20 units.');
  await createResearchProject({
    directory: projectDir,
    config: {
      schemaVersion: 'research-project@1',
      gateway: {
        mode: 'fixture',
        provider: 'synthetic',
        protocol: 'fixture@1',
        model: 'no-provider'
      },
      capabilities: ['report', 'child'],
      childExecution: {
        schemaVersion: 'child-execution@2',
        maxChildren: 2,
        maxConcurrent: 2,
        methods: [CLAIM_COMPARISON_METHOD]
      }
    }
  });
  const sources = await importProjectSources({ projectDir, files: [md] });
  const documentId = sources.catalog.documents[0].id;
  const create = async (runId) => {
    await submitResearchTask({
      projectDir,
      runId,
      question: 'Inspect synthetic evidence.',
      sourceManifestSha256: sources.manifestSha256
    });
    return { projectDir, runId };
  };
  return { create, documentId };
}

async function externalLock(t, key) {
  const actor = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import pg from 'pg';
    import { once } from 'node:events';
    const client = new pg.Client({ connectionString: process.env.OPEN_ETF_TEST_POSTGRES_URL });
    try {
      await client.connect();
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock($1::bigint)',[process.argv[1]]);
      process.send((await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
      await once(process, 'message');
      await client.query('ROLLBACK');
    } finally {
      await client.end();
      process.disconnect();
    }
  `,
      '--',
      key
    ],
    {
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      env: { OPEN_ETF_TEST_POSTGRES_URL: connectionString }
    }
  );
  const exited = once(actor, 'exit');
  let requested = false;
  t.after(async () => {
    if (!requested) actor.kill();
    await exited;
  });
  const [pid] = await Promise.race([
    once(actor, 'message'),
    exited.then(() => assert.fail('independent PostgreSQL lock actor exited early')),
    delay(3000).then(() => assert.fail('independent PostgreSQL lock actor timed out'))
  ]);
  return {
    pid,
    async release() {
      if (!requested) {
        requested = true;
        if (actor.connected) actor.send('release');
      }
      assert.equal((await exited)[0], 0);
    }
  };
}

test(
  'native Child receipt, parent interrupt and cold restart retain one output and one ledger',
  enabled,
  async (t) => {
    const { create, documentId } = await workspace(t);
    const target = await create('child-native-parent');
    const other = await create('independent-session');
    const http = createServer(async (_req, response) => {
      try {
        const { run } = await inspectResearchTask(other);
        response.end(JSON.stringify({ runId: run.runId, status: run.status }));
      } catch {
        response.writeHead(500).end();
      }
    });
    http.listen(0, '127.0.0.1');
    await once(http, 'listening');
    t.after(() => new Promise((resolve) => http.close(resolve)));

    const key = randomBytes(8).readBigInt64BE().toString();
    const observer = new pg.Client({ connectionString });
    await observer.connect();
    t.after(() => observer.end());
    const holder = await externalLock(t, key);
    const rootControl = new AbortController();
    const secondClaimObserved = Promise.withResolvers();
    let targetCalls = 0,
      childCalls = 0,
      spawnInserts = 0,
      publicationInserts = 0,
      replayedReceipts = 0,
      interrupt = true;
    const forceRestore = Atomics.wait;
    const bridge = t.mock.method(Atomics, 'wait', () =>
      assert.fail('native child composition entered the synchronous bridge')
    );
    const nativeQuery = pg.Client.prototype.query;
    const hook = t.mock.method(pg.Client.prototype, 'query', function (sql, ...args) {
      if (typeof sql === 'string' && sql.startsWith('INSERT INTO publication_versions('))
        publicationInserts++;
      if (
        typeof sql === 'string' &&
        sql.startsWith('INSERT INTO child_operation_receipts') &&
        args[0]?.[1] === 'spawn'
      ) {
        spawnInserts++;
        return nativeQuery
          .call(this, POSTGRES_SCOPE_LOCK, [key])
          .then(() => nativeQuery.call(this, sql, ...args));
      }
      return nativeQuery.call(this, sql, ...args);
    });
    const gateway = {
      mode: 'fixture',
      next({ messages, reservation }) {
        const values = messages.filter((m) => m.role === 'tool').map((m) => m.result.value);
        if (reservation.runId !== target.runId) {
          childCalls++;
          return values.length
            ? final('Synthetic observation: 20 units.')
            : call('child-page', 'read_page', { documentId, page: 1 });
        }
        targetCalls++;
        if (!values.length)
          return call('spawn', 'spawn_child', {
            methodId: 'claim-comparison',
            question: 'Inspect original source.',
            documents: [documentId]
          });
        const inspected = values.find(
          (v) => v.childControl?.action === 'inspect' && v.childControl.status === 'completed'
        );
        if (!inspected)
          return call('inspect-' + values.length, 'inspect_child', {
            childRunId: values[0].childControl.childRunId,
            waitMs: 1000
          });
        if (!values.some((v) => v?.path === 'report.md'))
          return call('save', 'save_report', {
            text: 'Synthetic report, 20 units [1].',
            sourceIds: inspected.sources.map((s) => s.sourceId)
          });
        return final('Original synthetic report retained.');
      }
    };
    const first = workResearchTask({
      ...target,
      gateway,
      hostSignal: rootControl.signal,
      async onCheckpoint(e) {
        if (e.runId === target.runId && e.phase === 'result-committed' && e.callId === 'spawn') {
          // Keep the first owner present until the duplicate admission actually checks its fence.
          await secondClaimObserved.promise;
          const { projectId } = await inspectResearchProject(target);
          const store = await openSession({
            directory: join(target.projectDir, 'sessions', target.runId),
            postgres: { connectionString, workspace: projectId, namespace: target.runId },
            existingOnly: true
          });
          try {
            const parent = await store.inspectAsync(target.runId);
            const token = { runId: parent.runId, owner: parent.owner, fence: parent.fence };
            const receipt = await store.childOperationAsync(target.runId, 'spawn');
            const { call, childRunId, value } = receipt;
            const retry = () => store.commitChildOperationAsync(token, { call, childRunId, value });
            assert.deepEqual(await Promise.all([retry(), retry()]), [receipt, receipt]);
            replayedReceipts += 2;
          } finally {
            store.close();
          }
        }
        if (
          interrupt &&
          e.runId === target.runId &&
          e.phase === 'result-committed' &&
          e.callId === 'save'
        ) {
          interrupt = false;
          rootControl.abort();
        }
      }
    });
    // Attach a handler immediately, so a failure doesn't hide the lock observation.
    void first.catch(() => {});
    try {
      await until(
        () => blocked(observer, holder.pid),
        'Child receipt did not reach its native locked write'
      );
      const independent = await fetch('http://127.0.0.1:' + http.address().port, {
        signal: AbortSignal.timeout(4000)
      });
      assert.deepEqual(await independent.json(), { runId: other.runId, status: 'active' });
      assert.equal(await blocked(observer, holder.pid), true);
      // The exact same intent races the original owner while the receipt is blocked.
      const duplicate = workResearchTask({
        ...target,
        gateway: {
          mode: 'fixture',
          next() {
            assert.fail('duplicate admitted dispatch');
          }
        }
      });
      void duplicate.catch(() => {});
      await holder.release();
      assert.equal((await duplicate).workerStatus, 'busy');
      secondClaimObserved.resolve();
      assert.equal((await first).workerStatus, 'interrupted');

      const interrupted = (await inspectResearchTask(target)).run;
      assert.equal(interrupted.status, 'active');
      assert.equal(interrupted.owner, null);
      const before = await inspectResearchChildren(target);
      assert.equal(before.items.length, 1);
      assert.equal(before.items[0].status, 'completed');
      assert.equal(before.items[0].consumption, 'consumed');
      assert.equal(spawnInserts, 1);

      const finished = await workResearchTask({ ...target, gateway });
      assert.equal(finished.run.status, 'completed', finished.run.snapshot.code);
      const output = await readResearchOutput(target);
      const after = await inspectResearchChildren(target);
      assert.deepEqual(after.items, before.items);
      assert.equal(after.admissionBlocked, 'parent-terminal');
      assert.match(output.report.text, /20 units/);
      const ledger = await inspectResearchCapacity(target);
      assert.equal(ledger.requests.length, childCalls + targetCalls);
      assert.ok(ledger.requests.every((r) => r.state === 'completed'));
      assert.equal(childCalls, 2);
      assert.equal(finished.run.rootUsage.model, ledger.requests.length);
      const cold = await workResearchTask({
        ...target,
        gateway: {
          mode: 'fixture',
          next() {
            assert.fail('cold Session must not dispatch');
          }
        }
      });
      assert.deepEqual(cold.publication, finished.publication);
      assert.deepEqual(await readResearchOutput(target), output);
      assert.deepEqual(await inspectResearchCapacity(target), ledger);
      assert.deepEqual(await inspectResearchChildren(target), after);
      const { stdout } = await promisify(execFile)(
        process.execPath,
        [
          'src/research-cli.mjs',
          'child',
          'list',
          '--project',
          target.projectDir,
          '--run',
          target.runId
        ],
        {
          env: {
            OPEN_ETF_AGENT_RUNTIME_STORE: 'postgres',
            OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: connectionString
          },
          timeout: 10000
        }
      );
      assert.deepEqual(JSON.parse(stdout), after);
      assert.equal(replayedReceipts, 2);
      assert.equal(spawnInserts, 1);
      assert.equal(publicationInserts, 1);
      assert.equal(bridge.mock.callCount(), 0);
    } finally {
      await holder.release();
      secondClaimObserved.resolve();
      rootControl.abort();
      await first.catch(() => {});
      hook.mock.restore();
      bridge.mock.restore();
      assert.equal(Atomics.wait, forceRestore);
    }
  }
);

test(
  'native root cancellation fences a late Child result without another charge or publication',
  enabled,
  async (t) => {
    const { create, documentId } = await workspace(t);
    const target = await create('cancel-native-parent');
    const other = await create('unrelated-parent-scope');
    const entered = Promise.withResolvers(),
      late = Promise.withResolvers();
    let childCalls = 0,
      parentCalls = 0;
    const bridge = t.mock.method(Atomics, 'wait', () =>
      assert.fail('Child cancellation entered the synchronous bridge')
    );
    const pending = workResearchTask({
      ...target,
      gateway: {
        mode: 'fixture',
        async next({ reservation }) {
          if (reservation.runId === target.runId) {
            parentCalls++;
            assert.equal(parentCalls, 1);
            return call('spawn', 'spawn_child', {
              methodId: 'claim-comparison',
              question: 'Inspect original source.',
              documents: [documentId]
            });
          }
          childCalls++;
          entered.resolve();
          await late.promise;
          return final('A late synthetic result that does not own the fence.');
        }
      }
    });
    void pending.catch(() => {});
    try {
      await Promise.race([
        entered.promise,
        delay(5000).then(() => assert.fail('Child did not reserve its provider attempt'))
      ]);
      const admitted = await inspectResearchChildren(target);
      const childRunId = admitted.items[0].runId;
      await assert.rejects(cancelResearchChild({ ...other, childRunId }), { code: 'UNKNOWN_RUN' });
      // Root and explicit Child cancellation may win in either order. The
      // original still-inflight provider response cannot finish this Child.
      const [first, repeated, stopped] = await Promise.all([
        cancelResearchChild({ ...target, childRunId }),
        cancelResearchChild({ ...target, childRunId }),
        cancelResearchTask(target)
      ]);
      assert.equal(first.items[0].status, 'cancelled');
      assert.equal(repeated.items[0].status, 'cancelled');
      assert.equal(stopped.status, 'cancelled');
      late.resolve();
      const finished = await pending;
      assert.equal(finished.run.status, 'cancelled');
      assert.equal(finished.publication, null);
      const graph = await inspectResearchChildren(target);
      assert.equal(graph.items.length, 1);
      assert.equal(graph.items[0].status, 'cancelled');
      assert.equal(graph.items[0].gatewayOutcome, 'unknown');
      assert.deepEqual(graph.items[0].result.sources, []);
      const ledger = await inspectResearchCapacity(target);
      assert.equal(parentCalls, 1);
      assert.equal(childCalls, 1);
      const observed = ledger.requests.map(({ runId, modelOrdinal, state }) => ({
        runId,
        modelOrdinal,
        state
      }));
      const childLedger = observed.filter((r) => r.runId === childRunId);
      assert.equal(childLedger.length, 1, JSON.stringify(observed));
      assert.equal(childLedger[0].state, 'unknown');
      const sentParent = observed.filter(
        (r) => r.runId === target.runId && r.state === 'completed'
      );
      assert.equal(sentParent.length, 1, JSON.stringify(observed));
      assert.equal(new Set(observed.map((r) => r.modelOrdinal)).size, observed.length);
      assert.equal(finished.run.rootUsage.model, observed.length);
      assert.ok(
        observed.every((r) => ['unknown', 'completed', 'cancelled'].includes(r.state)),
        JSON.stringify(observed)
      );
      const cold = await workResearchTask({
        ...target,
        gateway: {
          mode: 'fixture',
          next() {
            assert.fail('cancellation must not replay');
          }
        }
      });
      assert.deepEqual(cold.run, finished.run);
      assert.deepEqual(await inspectResearchCapacity(target), ledger);
      assert.deepEqual(await inspectResearchChildren(target), graph);
      assert.equal(bridge.mock.callCount(), 0);
    } finally {
      late.resolve();
      await pending.catch(() => {});
      bridge.mock.restore();
    }
  }
);

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import pg from 'pg';
import { startLocalGui } from '../src/gui-server.mjs';
import {
  inspectResearchCapacity,
  inspectResearchTask,
  workResearchTask
} from '../src/research-project.mjs';
import { POSTGRES_SCOPE_LOCK } from '../src/postgres-owner-scope.mjs';

const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const open = { skip: !connectionString && 'requires a disposable PostgreSQL role', timeout: 35000 };
const terminalSql =
  'UPDATE runs SET snapshot=$1,status=$2,owner=NULL,lease_until=0 WHERE run_id=$3 RETURNING *';

async function waitFor(read, accept, message) {
  for (let attempt = 0; attempt < 120; attempt++) {
    const value = await read();
    if (accept(value)) return value;
    await delay(25);
  }
  assert.fail(message);
}

for (const publicationCommitted of [true, false]) {
  test(
    `required-report GUI waits natively and proves or rejects the original first receipt (${publicationCommitted ? 'committed' : 'rolled back'})`,
    open,
    async (t) => {
      const root = resolve('test-output');
      await mkdir(root, { recursive: true });
      const projectDir = await mkdtemp(join(root, 'pg-required-report-'));
      const saved = {
        OPEN_ETF_AGENT_RUNTIME_STORE: process.env.OPEN_ETF_AGENT_RUNTIME_STORE,
        OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL
      };
      process.env.OPEN_ETF_AGENT_RUNTIME_STORE = 'postgres';
      process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL = connectionString;
      const blocker = new pg.Client({ connectionString });
      let server;
      t.after(async () => {
        try {
          await blocker.end();
          await server?.close();
        } finally {
          for (const [name, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
          }
          await rm(projectDir, { recursive: true, force: true });
        }
      });
      await blocker.connect();
      server = await startLocalGui({ projectDir, processRole: 'web' });
      const send = async (path, status, body) => {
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
          signal: AbortSignal.timeout(3000)
        });
        assert.equal(response.status, status);
        return await response.json();
      };
      const workspace = await send('/api/workspace', 200);
      const create = async () =>
        '/api/conversations/' + (await send('/api/conversations', 201, {})).id;
      const input = (messageId) => ({
        messageId,
        question: 'Read the synthetic fixture.',
        sourceId: workspace.sources[0].id
      });
      const history = async (path) => (await send(path, 200)).messages[0];
      const settled = (path) =>
        waitFor(
          () => history(path),
          (message) => Boolean(message && !message.working && message.status !== 'active'),
          'fixture run did not settle'
        );
      const independent = await create();
      await send(independent + '/messages', 202, input('independent'));
      const independentReport = await settled(independent);
      assert.equal(independentReport.status, 'completed');

      const target = await create();
      // This lock is test-owned, not a new product lock or a synthetic timeout.
      // Pause the actual native INSERT after its normal Session lock is acquired.
      const key = randomBytes(8).readBigInt64BE().toString();
      const [{ pid }] = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows;
      await blocker.query('BEGIN');
      await blocker.query(POSTGRES_SCOPE_LOCK, [key]);
      let publicationInserts = 0;
      let terminalUpdates = 0;
      let lostAcks = 0,
        lostPublicationAcks = 0;
      let guarded = false;
      const wait = Atomics.wait;
      const bridge = t.mock.method(Atomics, 'wait', (...args) => {
        if (guarded) assert.fail('required-report publication/readback used the sync bridge');
        return wait(...args);
      });
      const query = pg.Client.prototype.query;
      const finishing = new WeakSet(),
        publishing = new WeakSet();
      const probe = t.mock.method(pg.Client.prototype, 'query', function (sql, ...args) {
        if (typeof sql === 'string' && sql.startsWith('INSERT INTO publication_versions(')) {
          publicationInserts++;
          publishing.add(this);
          guarded = true;
          return query
            .call(this, POSTGRES_SCOPE_LOCK, [key])
            .then(() => query.call(this, sql, ...args));
        }
        if (sql === terminalSql) {
          terminalUpdates++;
          finishing.add(this);
        }
        if (sql === 'COMMIT' && publishing.delete(this)) {
          lostPublicationAcks++;
          return query
            .call(this, publicationCommitted ? 'COMMIT' : 'ROLLBACK', ...args)
            .then(() => {
              throw new Error('Synthetic lost publication COMMIT acknowledgement');
            });
        }
        if (sql === 'COMMIT' && finishing.delete(this)) {
          lostAcks++;
          return query.call(this, sql, ...args).then(() => {
            throw new Error('Synthetic lost terminal COMMIT acknowledgement');
          });
        }
        return query.call(this, sql, ...args);
      });
      let submitted;
      try {
        submitted = await send(target + '/messages', 202, input('target'));
        const blocked = async () =>
          (
            await blocker.query(
              'SELECT EXISTS(SELECT FROM pg_locks WHERE NOT granted AND $1=ANY(pg_blocking_pids(pid))) AS waiting',
              [pid]
            )
          ).rows[0].waiting;
        await waitFor(
          blocked,
          Boolean,
          'native first publication never waited on its fixture lock'
        );
        assert.deepEqual(await history(independent), independentReport);
        assert.ok(await blocked(), 'independent HTTP history completed before the blocked write');
      } finally {
        await blocker.query('ROLLBACK');
      }

      const finished = await settled(target).catch(async (error) => {
        const { run } = await inspectResearchTask({ projectDir, runId: submitted.runId });
        const { status, snapshot } = run;
        t.diagnostic(
          JSON.stringify({
            publicationInserts,
            terminalUpdates,
            lostAcks,
            lostPublicationAcks,
            status,
            phase: snapshot.phase,
            code: snapshot.code,
            gatewayOutcome: snapshot.gatewayOutcome
          })
        );
        throw error;
      });
      assert.equal(finished.status, publicationCommitted ? 'completed' : 'failed');
      if (publicationCommitted) {
        assert.equal(finished.output.publicationStatus, 'published');
        assert.equal(finished.output.answer, '演练报告已保存。');
        assert.match(finished.output.report.text, /离线演练报告/);
      } else {
        const { run } = await inspectResearchTask({ projectDir, runId: submitted.runId });
        assert.equal(run.snapshot.publication, undefined);
        assert.equal(run.snapshot.code, 'POSTGRES_ACK_UNKNOWN');
        assert.notEqual(finished.output?.publicationStatus, 'published');
      }
      assert.equal(publicationInserts, 1);
      assert.equal(terminalUpdates, 1);
      assert.equal(lostAcks, 1);
      assert.equal(lostPublicationAcks, 1);

      const ledger = await inspectResearchCapacity({ projectDir, runId: submitted.runId });
      assert.deepEqual(
        ledger.requests.map(({ modelOrdinal, state }) => [modelOrdinal, state]),
        [1, 2, 3].map((ordinal) => [ordinal, 'completed'])
      );

      await server.close();
      server = await startLocalGui({ projectDir, processRole: 'web' });
      assert.deepEqual(await history(target), finished);
      const cold = await workResearchTask({
        projectDir,
        runId: submitted.runId,
        checkpointAccess: 'postgres-async@1',
        gateway: {
          mode: 'fixture',
          next() {
            assert.fail('a completed report must not dispatch');
          }
        }
      });
      assert.equal(cold.workerStatus, 'settled');
      assert.equal(cold.publication?.revision ?? null, publicationCommitted ? 1 : null);
      assert.deepEqual(cold.run.rootUsage, { model: 3, tool: 2 });
      assert.deepEqual(
        await inspectResearchCapacity({ projectDir, runId: submitted.runId }),
        ledger
      );
      assert.equal(publicationInserts, 1);
      assert.equal(terminalUpdates, 1);
      probe.mock.restore();
      bridge.mock.restore();
    }
  );
}

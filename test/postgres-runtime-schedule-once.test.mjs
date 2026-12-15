import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import workers from 'node:worker_threads';
import { syncBuiltinESMExports } from 'node:module';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { promisify } from 'node:util';
import pg from 'pg';
import { readOwnerSavedResearch } from '../src/gui-host/owner-saved-research.mts';
import { POSTGRES_SCOPE_LOCK } from '../src/postgres/owner-scope.mts';
import { projectPostgres } from '../src/research-project/persistence.mts';
import { runResearchCli } from '../src/research-project/cli.mts';
import {
  inspectResearchCapacity,
  inspectResearchProject,
  inspectResearchScheduledTask,
  materializeResearchScheduledTask,
  readResearchOutput
} from '../src/research-project/project.mts';
import { scheduleRunId } from '../src/schedule/schedule.mts';
import { openSession } from '../src/session/owner.mts';

const url = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const source = 'Original synthetic one-shot research.\n';
const report = '# One-shot synthetic report\n\nThe original text is unchanged [1].';
const digest = (text) => createHash('sha256').update(text).digest('hex');
const providerEndpoint = 'https://once-synthetic.invalid/v1/chat/completions';
const pgEnvironment = {
  OPEN_ETF_AGENT_RUNTIME_STORE: 'postgres',
  OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: url,
  OPEN_ETF_ONCE_FIXTURE_KEY: 'fixture-placeholder'
};
const commands = {
  skip: !url && 'requires a disposable PostgreSQL database',
  timeout: 40000
};

function proposal(message, finish_reason) {
  return Response.json({
    choices: [{ message: { role: 'assistant', ...message }, finish_reason }]
  });
}
function call(name, args) {
  return proposal(
    {
      tool_calls: [
        { type: 'function', id: name, function: { name, arguments: JSON.stringify(args) } }
      ]
    },
    'tool_calls'
  );
}
const noDispatch =
  'data:text/javascript,' +
  encodeURIComponent('globalThis.fetch=()=>process.exit(92);Atomics.wait=()=>process.exit(91)');

async function makeFixture(t, names) {
  const root = resolve('test-output');
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, 'pg-once-runner-'));
  const projectDir = join(directory, 'project');
  const old = Object.fromEntries(
    Object.keys(pgEnvironment).map((name) => [name, process.env[name]])
  );
  Object.assign(process.env, pgEnvironment);
  t.after(async () => {
    for (const [name, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(directory, { recursive: true, force: true });
  });
  let clock = Date.now();
  const due = clock + 60_000;
  t.mock.method(Date, 'now', () => clock);
  const args = (...parts) => [...parts, '--project', projectDir];
  const execute = async (parts, signals = new EventEmitter()) => {
    let stdout = '',
      stderr = '';
    const code = await runResearchCli(args(...parts), {
      stdout: { write: (value) => (stdout += value) },
      stderr: { write: (value) => (stderr += value) },
      signals
    });
    assert.equal(code, 0, stderr);
    return JSON.parse(stdout);
  };
  const config = join(directory, 'project.json');
  await writeFile(
    config,
    JSON.stringify({
      schemaVersion: 'research-project@1',
      gateway: {
        mode: 'live',
        provider: 'isolated-fixture',
        endpoint: providerEndpoint,
        apiKeyEnv: 'OPEN_ETF_ONCE_FIXTURE_KEY',
        protocol: 'chat-completions',
        model: 'synthetic'
      },
      capabilities: ['schedule', 'report', 'task-time'],
      limits: { timeoutMs: 120_000 }
    })
  );
  const { projectId } = await execute(['project', 'init', '--config', config]);
  assert.match(projectId, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
  const runDue = ['schedule', 'run-due', '--project-id', projectId];
  const input = join(directory, 'source.md'),
    list = join(directory, 'files.json'),
    question = join(directory, 'question.txt');
  await writeFile(input, source);
  await writeFile(list, JSON.stringify([input]));
  await writeFile(question, 'Read the original synthetic source and preserve the report.');
  const { manifestSha256: manifest } = await execute(['source', 'import', '--files', list]);
  const schedule = (name) => ({
    scheduleId: 'once-' + name,
    definitionRevision: 1,
    scheduledInstant: new Date(due).toISOString(),
    timeZone: 'UTC',
    maxLatenessMs: 90_000
  });
  for (const name of names) {
    const schedulePath = join(directory, name + '.json');
    await writeFile(schedulePath, JSON.stringify(schedule(name)));
    await execute([
      'schedule',
      'confirm',
      '--run',
      name,
      '--schedule',
      schedulePath,
      '--question',
      question,
      '--manifest',
      manifest,
      '--confirm-once',
      '--approve-provider',
      '--approve-data',
      '--approve-cost'
    ]);
  }
  return {
    projectDir,
    execute,
    runDue,
    schedule,
    wake() {
      clock = due + 1;
    },
    async cold(parts) {
      const guard = noDispatch + ';Date.now=()=>' + clock;
      const { stdout } = await promisify(execFile)(
        process.execPath,
        ['--import', guard, 'src/research-cli.mjs', ...args(...parts)],
        { env: pgEnvironment, encoding: 'utf8', timeout: 12000 }
      );
      return JSON.parse(stdout);
    }
  };
}

function mockOnceReport(t) {
  return t.mock.method(globalThis, 'fetch', async (endpoint, request) => {
    assert.equal(String(endpoint), providerEndpoint);
    const tool = JSON.parse(request.body)
      .messages.filter((m) => m.role === 'tool')
      .map((m) => JSON.parse(m.content).value);
    if (!tool.length) return call('read_page', { documentId: 'text:' + digest(source), page: 1 });
    if (tool.length === 1)
      return call('save_report', { text: report, sourceIds: [tool[0].sourceId] });
    return proposal({ content: 'The one-shot report was saved.' }, 'stop');
  });
}

test(
  'Owner saved research lists and reopens the exact completed one-shot Run by task key',
  commands,
  async (t) => {
    const f = await makeFixture(t, ['only']);
    const transport = mockOnceReport(t);
    const { projectId } = await inspectResearchProject({ projectDir: f.projectDir });
    const owner = { projectDir: f.projectDir, projectId };
    const path = '/api/saved-research';
    assert.deepEqual((await readOwnerSavedResearch(path, owner)).body.items, []);
    f.wake();
    assert.equal((await f.execute(f.runDue)).attempted, 1);
    const output = await readResearchOutput({ projectDir: f.projectDir, runId: 'only' });
    assert.equal(output.runId, scheduleRunId(f.schedule('only')));
    assert.equal(output.status, 'completed');
    // Stable URLs use the task key, not the derived occurrence ID. Both reads
    // must still bind to this Project's exact completed occurrence.
    const listing = await readOwnerSavedResearch(path, owner);
    assert.equal(listing.status, 200);
    assert.equal(listing.body.items.length, 1);
    const [{ ref }] = listing.body.items;
    assert.match(ref, /^only~[a-f0-9]{64}$/u);
    const detail = path + '/' + ref;
    const reopened = await readOwnerSavedResearch(detail, owner);
    assert.equal(reopened.status, 200);
    assert.equal(reopened.body.report.text, output.report.text);
    assert.equal(reopened.body.report.revisionId, output.revision.revisionId);
    assert.equal(reopened.body.citations[0].sha256, output.revision.sources[0].sha256);
    assert.equal(
      (await readOwnerSavedResearch(detail, { ...owner, projectId: 'other' })).status,
      404
    );
    assert.equal(transport.mock.callCount(), 3);
  }
);

test(
  'live one-shot CLI admits one original Worker, publishes natively while locked, and cold-reads exact report',
  commands,
  async (t) => {
    const f = await makeFixture(t, ['only']);
    const bridge = t.mock.method(Atomics, 'wait', () =>
      assert.fail('selected Worker used the PostgreSQL sync bridge')
    );
    const transport = mockOnceReport(t);
    const task = { projectDir: f.projectDir, runId: 'only' };
    const referenceBefore = (await inspectResearchScheduledTask(task)).schedule.reference;
    assert.equal((await inspectResearchScheduledTask(task)).schedule.runId, null);
    f.wake();
    const lock = new pg.Client({ connectionString: url });
    await lock.connect();
    let publications = 0;
    const key = '-' + randomBytes(6).readUIntBE(0, 6);
    try {
      const [{ pid }] = (await lock.query('SELECT pg_backend_pid() AS pid')).rows;
      await lock.query('BEGIN');
      await lock.query(POSTGRES_SCOPE_LOCK, [key]);
      const query = pg.Client.prototype.query;
      t.mock.method(pg.Client.prototype, 'query', function (sql, ...args) {
        if (typeof sql === 'string' && sql.startsWith('INSERT INTO publication_versions(')) {
          publications++;
          return query
            .call(this, POSTGRES_SCOPE_LOCK, [key])
            .then(() => query.call(this, sql, ...args));
        }
        return query.call(this, sql, ...args);
      });
      const work = f.execute(f.runDue).then(
        (result) => ({ result }),
        (error) => ({ error })
      );
      const waiting = async () =>
        (
          await lock.query(
            'SELECT EXISTS(SELECT FROM pg_locks WHERE NOT granted AND $1=ANY(pg_blocking_pids(pid))) AS waiting',
            [pid]
          )
        ).rows[0].waiting;
      const start = performance.now();
      while (!(await waiting())) {
        assert.ok(
          performance.now() - start < 3500,
          'actual one-shot CLI never entered native publication'
        );
        const early = await Promise.race([work, delay(20)]);
        if (early?.error) throw early.error;
        assert.equal(early, undefined, 'Worker settled before the locked write');
      }
      // The losing wake and a read use the same event loop while original commit is waiting.
      assert.deepEqual(await f.execute(f.runDue), {
        attempted: 0,
        items: [],
        interrupted: false
      });
      const whileLocked = await f.execute(['schedule', 'inspect', '--run', 'only']);
      assert.equal(whileLocked.run.runId, scheduleRunId(f.schedule('only')));
      assert.equal(whileLocked.run.status, 'active');
      assert.ok(await waiting());
      await lock.query('ROLLBACK');
      const { result, error } = await work;
      if (error) throw error;
      assert.equal(result.attempted, 1);
      assert.deepEqual(result.items, [
        { runId: 'only', state: 'materialized', workerStatus: 'settled' }
      ]);
    } finally {
      await lock.end();
    }
    assert.equal(transport.mock.callCount(), 3);
    assert.equal(publications, 1);
    assert.equal(bridge.mock.callCount(), 0);
    const original = await inspectResearchScheduledTask(task);
    assert.equal(original.run.status, 'completed');
    assert.equal(original.run.fence, 1);
    assert.deepEqual(original.schedule.reference, referenceBefore);
    assert.equal(Object.hasOwn(original.schedule, 'materializedNow'), false);
    assert.deepEqual(original.run.rootUsage, { model: 3, tool: 2 });
    const output = await readResearchOutput(task);
    assert.equal(output.publication.receipt.revision, 1);
    assert.equal(output.report.sha256, digest(output.report.text));
    const ledger = await inspectResearchCapacity(task);
    assert.deepEqual(
      ledger.requests.map(({ modelOrdinal, state }) => [modelOrdinal, state]),
      [
        [1, 'completed'],
        [2, 'completed'],
        [3, 'completed']
      ]
    );
    assert.deepEqual(await f.cold(f.runDue), {
      attempted: 0,
      items: [],
      interrupted: false
    });
    assert.deepEqual(await f.cold(['run', 'report', '--run', 'only']), output);
    assert.deepEqual(await inspectResearchCapacity(task), ledger);
    assert.deepEqual(await inspectResearchScheduledTask(task), original);
  }
);

test(
  'one-shot materialized by another owner cannot be claimed; interrupted charged model stays unknown and cannot be reawakened',
  commands,
  async (t) => {
    const f = await makeFixture(t, ['already', 'target']);
    const host = new EventEmitter();
    const bridge = t.mock.method(Atomics, 'wait', () =>
      assert.fail('selected Worker used the PostgreSQL sync bridge')
    );
    let dispatched = 0;
    t.mock.method(globalThis, 'fetch', async (endpoint) => {
      assert.equal(String(endpoint), providerEndpoint);
      dispatched++;
      host.emit('SIGINT');
      throw new Error('unknown synthetic transport');
    });
    f.wake();
    const past = { projectDir: f.projectDir, runId: 'already' };
    const previous = await materializeResearchScheduledTask(past);
    assert.equal(previous.state, 'materialized');
    assert.equal(Object.hasOwn(previous, 'materializedNow'), false);
    const frozen = await inspectResearchProject({ projectDir: f.projectDir });
    const reopened = await openSession({
      directory: join(f.projectDir, 'sessions', 'already'),
      profile: 'schedule-occurrence@1',
      postgres: { ...projectPostgres(frozen), namespace: 'already' },
      existingOnly: true
    });
    try {
      // A cold Session cannot gain the original first-wake capability.
      await assert.rejects(
        async () => await reopened.claimFreshScheduleAsync(previous.runId, 'different-observer'),
        {
          code: 'SCHEDULE_FRESH_WORKER_REQUIRED'
        }
      );
    } finally {
      reopened.close();
    }
    const result = await f.execute(f.runDue, host);
    assert.equal(result.interrupted, true);
    assert.equal(result.attempted, 1);
    assert.deepEqual(result.items, [
      { runId: 'target', state: 'materialized', workerStatus: 'interrupted' }
    ]);
    assert.equal(dispatched, 1);
    const target = { projectDir: f.projectDir, runId: 'target' };
    const original = await inspectResearchScheduledTask(target);
    assert.equal(original.run.runId, scheduleRunId(f.schedule('target')));
    assert.equal(original.run.snapshot.phase, 'model-reserved');
    assert.equal(original.run.snapshot.gatewayOutcome, 'unknown');
    assert.deepEqual(original.run.rootUsage, { model: 1, tool: 0 });
    const ledger = await inspectResearchCapacity(target);
    assert.deepEqual(
      ledger.requests.map(({ modelOrdinal, state, localRelease }) => [
        modelOrdinal,
        state,
        Boolean(localRelease)
      ]),
      [[1, 'unknown', false]]
    );
    assert.deepEqual(await f.cold(f.runDue), {
      attempted: 0,
      items: [],
      interrupted: false
    });
    assert.deepEqual(await inspectResearchCapacity(target), ledger);
    assert.deepEqual(await inspectResearchScheduledTask(target), original);
    // A deliberate manual work request can close the original interrupted Run,
    // but may not redispatch the saved uncertain request or alter the debit.
    const manual = await f.cold(['run', 'work', '--run', 'target']);
    assert.equal(manual.run.status, 'failed');
    assert.equal(manual.code, 'MODEL_OUTCOME_UNKNOWN');
    assert.deepEqual(manual.run.rootUsage, { model: 1, tool: 0 });
    const closed = await inspectResearchScheduledTask(target);
    assert.deepEqual(closed.schedule.reference, original.schedule.reference);
    assert.equal(closed.run.runId, original.run.runId);
    assert.deepEqual(await inspectResearchCapacity(target), ledger);
    assert.deepEqual(await f.cold(['run', 'work', '--run', 'target']), manual);
    assert.equal(dispatched, 1);
    const old = await inspectResearchScheduledTask(past);
    assert.equal(old.run.runId, previous.runId);
    assert.deepEqual(old.run.rootUsage, { model: 0, tool: 0 });
    assert.equal(bridge.mock.callCount(), 0);
    assert.doesNotMatch(
      await readFile(join(f.projectDir, 'project.json'), 'utf8'),
      /connectionString/
    );
  }
);

test(
  'a committed one-shot publication with lost ACK is readable but does not become a successful or retriable occurrence',
  commands,
  async (t) => {
    const f = await makeFixture(t, ['target']);
    t.mock.method(Atomics, 'wait', () =>
      assert.fail('selected Worker used the PostgreSQL sync bridge')
    );
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async (endpoint, request) => {
      assert.equal(String(endpoint), providerEndpoint);
      const results = JSON.parse(request.body)
        .messages.filter((m) => m.role === 'tool')
        .map((m) => JSON.parse(m.content).value);
      calls++;
      if (!results.length)
        return call('read_page', { documentId: 'text:' + digest(source), page: 1 });
      if (results.length === 1)
        return call('save_report', { text: report, sourceIds: [results[0].sourceId] });
      return proposal({ content: 'The exact committed one-shot answer.' }, 'stop');
    });
    const query = pg.Client.prototype.query;
    const publication = new WeakSet();
    let writes = 0,
      losses = 0;
    t.mock.method(pg.Client.prototype, 'query', function (sql, ...args) {
      if (typeof sql === 'string' && sql.startsWith('INSERT INTO publication_versions(')) {
        writes++;
        publication.add(this);
      }
      if (sql === 'COMMIT' && publication.delete(this)) {
        losses++;
        return query.call(this, sql, ...args).then(() => {
          throw new Error('Synthetic lost one-shot publication COMMIT acknowledgement');
        });
      }
      return query.call(this, sql, ...args);
    });
    f.wake();
    assert.equal((await f.execute(f.runDue)).attempted, 1);
    const task = { projectDir: f.projectDir, runId: 'target' };
    const original = await inspectResearchScheduledTask(task);
    assert.equal(original.run.status, 'failed');
    assert.equal(original.run.snapshot.code, 'POSTGRES_ACK_UNKNOWN');
    assert.equal(original.run.snapshot.publication, undefined);
    assert.deepEqual(original.run.rootUsage, { model: 3, tool: 2 });
    assert.equal(losses, 1);
    assert.equal(writes, 1);
    assert.equal(calls, 3);
    const output = await readResearchOutput(task);
    assert.equal(output.status, 'failed');
    assert.equal(output.publication.content.text, 'The exact committed one-shot answer.');
    assert.equal(output.publication.receipt.revision, 1);
    const ledger = await inspectResearchCapacity(task);
    assert.deepEqual(
      ledger.requests.map(({ state }) => state),
      ['completed', 'completed', 'completed']
    );
    assert.deepEqual(await f.cold(['run', 'report', '--run', 'target']), output);
    assert.deepEqual(await f.cold(f.runDue), {
      attempted: 0,
      items: [],
      interrupted: false
    });
    assert.equal(writes, 1);
    assert.deepEqual(await inspectResearchScheduledTask(task), original);
    assert.deepEqual(await inspectResearchCapacity(task), ledger);
  }
);

test(
  'an acknowledged-in-PostgreSQL materialization with lost client ACK grants no cold dispatch authority',
  commands,
  async (t) => {
    const f = await makeFixture(t, ['target']);
    const bridge = t.mock.method(Atomics, 'wait', () =>
      assert.fail('selected Worker used the PostgreSQL sync bridge')
    );
    const provider = t.mock.method(globalThis, 'fetch', () =>
      assert.fail('unknown materialization must not dispatch')
    );
    const query = pg.Client.prototype.query;
    const materializing = new WeakSet();
    let losses = 0;
    t.mock.method(pg.Client.prototype, 'query', function (sql, ...args) {
      if (
        typeof sql === 'string' &&
        sql.startsWith("UPDATE schedule_occurrences SET state='materialized'")
      )
        materializing.add(this);
      if (sql === 'COMMIT' && materializing.delete(this)) {
        losses++;
        return query.call(this, sql, ...args).then(() => {
          throw new Error('Synthetic lost one-shot materialization COMMIT acknowledgement');
        });
      }
      return query.call(this, sql, ...args);
    });
    f.wake();
    await assert.rejects(f.execute(f.runDue), /POSTGRES_ACK_UNKNOWN/);
    const task = { projectDir: f.projectDir, runId: 'target' };
    const original = await inspectResearchScheduledTask(task);
    assert.equal(losses, 1);
    assert.equal(original.schedule.state, 'materialized');
    assert.equal(original.run.runId, scheduleRunId(f.schedule('target')));
    assert.equal(original.run.fence, 0);
    assert.equal(original.run.snapshot.phase, 'ready');
    assert.deepEqual(original.run.rootUsage, { model: 0, tool: 0 });
    assert.deepEqual(await f.cold(f.runDue), {
      attempted: 0,
      items: [],
      interrupted: false
    });
    assert.deepEqual(await inspectResearchScheduledTask(task), original);
    assert.equal(provider.mock.callCount(), 0);
    assert.equal(bridge.mock.callCount(), 0);
  }
);

test(
  'an explicit CLI claims the authorized original one-shot occurrence without a synchronous Worker',
  commands,
  async (t) => {
    const f = await makeFixture(t, ['manual', 'other']);
    const manual = { projectDir: f.projectDir, runId: 'manual' };
    const other = { projectDir: f.projectDir, runId: 'other' };
    const Worker = workers.Worker;
    let workersStarted = 0;
    workers.Worker = class extends Worker {
      constructor(source, ...args) {
        if (String(source).endsWith('/postgres-client-worker.mjs')) {
          workersStarted++;
          assert.fail('manual schedule constructed the legacy bridge');
        }
        super(source, ...args);
      }
    };
    syncBuiltinESMExports();
    t.after(() => {
      workers.Worker = Worker;
      syncBuiltinESMExports();
      assert.equal(workersStarted, 0);
    });
    f.wake();
    const original = await materializeResearchScheduledTask(manual);
    assert.equal(original.state, 'materialized');
    assert.equal(Object.hasOwn(original, 'materializedNow'), false);

    const bridge = t.mock.method(Atomics, 'wait', () =>
      assert.fail('manual schedule used a sync postgres operation')
    );
    const requests = [];
    const sent = Promise.withResolvers(),
      releaseTransport = Promise.withResolvers();
    t.mock.method(globalThis, 'fetch', async (endpoint, payload) => {
      assert.equal(String(endpoint), providerEndpoint);
      const items = JSON.parse(payload.body)
        .messages.filter((m) => m.role === 'tool')
        .map((item) => JSON.parse(item.content).value);
      requests.push(items.length);
      if (!items.length) {
        sent.resolve();
        await releaseTransport.promise;
        return call('read_page', { documentId: 'text:' + digest(source), page: 1 });
      }
      if (items.length === 1)
        return call('save_report', { text: report, sourceIds: [items[0].sourceId] });
      return proposal({ content: 'Manually completed synthetic report.' }, 'stop');
    });
    const testLock = new pg.Client({ connectionString: url });
    await testLock.connect();
    const [{ pid }] = (await testLock.query('SELECT pg_backend_pid() AS pid')).rows;
    await testLock.query('BEGIN');
    const key = '-' + randomBytes(6).readUIntBE(0, 6);
    await testLock.query(POSTGRES_SCOPE_LOCK, [key]);
    const isBlocked = async () =>
      (
        await testLock.query(
          'SELECT EXISTS(SELECT FROM pg_locks WHERE NOT granted AND $1=ANY(pg_blocking_pids(pid))) AS blocked',
          [pid]
        )
      ).rows[0].blocked;
    const query = pg.Client.prototype.query;
    let writes = 0;
    t.mock.method(pg.Client.prototype, 'query', function (sql, ...args) {
      if (typeof sql === 'string' && sql.startsWith('INSERT INTO publication_versions(')) {
        writes++;
        return query
          .call(this, POSTGRES_SCOPE_LOCK, [key])
          .then(() => query.call(this, sql, ...args));
      }
      return query.call(this, sql, ...args);
    });
    const working = f.execute(['run', 'work', '--run', 'manual']).then(
      (value) => ({ value }),
      (error) => ({ error })
    );
    try {
      await Promise.race([
        sent.promise,
        working.then(({ error }) => {
          throw error ?? new Error('original manual request did not dispatch');
        })
      ]);
      const busy = await f.cold(['run', 'work', '--run', 'manual']);
      assert.equal(busy.run.status, 'active');
      assert.deepEqual(busy.run.rootUsage, { model: 1, tool: 0 });
      assert.deepEqual(requests, [0], 'a second manual caller must not dispatch or take over');
      releaseTransport.resolve();
      const limit = performance.now() + 4500;
      while (!(await isBlocked())) {
        assert.ok(
          performance.now() < limit,
          'manual worker never entered its frozen first-publication transaction'
        );
        const early = await Promise.race([working, delay(15)]);
        if (early?.error) throw early.error;
        assert.equal(early, undefined, 'manual worker settled before release');
      }
      const visible = await inspectResearchScheduledTask(other);
      assert.equal(visible.schedule.state, 'confirmed');
      assert.ok(
        await isBlocked(),
        'independent schedule remains readable with the original write held'
      );
    } finally {
      releaseTransport.resolve();
      await testLock.query('ROLLBACK');
      await testLock.end();
      await working;
    }
    const { value, error } = await working;
    if (error) throw error;
    assert.equal(value.run.status, 'completed');
    assert.equal(value.run.runId, original.runId);
    assert.deepEqual(value.run.rootUsage, { model: 3, tool: 2 });
    assert.equal(value.output.publication.receipt.revision, 1);
    assert.equal(value.output.report.sha256, digest(value.output.report.text));
    assert.equal((await inspectResearchScheduledTask(manual)).run.fence, 1);
    const ledger = await inspectResearchCapacity(manual);
    assert.deepEqual(await f.cold(['run', 'work', '--run', 'manual']), value);
    assert.deepEqual(await inspectResearchCapacity(manual), ledger);
    assert.deepEqual(requests, [0, 1, 2]);
    assert.equal(writes, 1);
    assert.equal(bridge.mock.callCount(), 0);
  }
);

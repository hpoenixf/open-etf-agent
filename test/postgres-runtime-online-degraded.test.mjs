import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import pg from 'pg';
import { startLocalGui } from '../src/gui-host/server.mts';
import { POSTGRES_SCOPE_LOCK } from '../src/postgres/owner-scope.mts';
import {
  inspectResearchCapacity,
  readResearchOutput,
  workResearchTask
} from '../src/research-project/project.mts';

const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const source = await readFile(new URL('../src/gui/etf-fees.md', import.meta.url));
const body = 'Synthetic prose with an unverified calculation [C1].';
const toyRoute = {
  gateway: {
    provider: 'fixture-compatible-adapter',
    endpoint: 'https://api.invalid/v1/chat/completions',
    model: 'test-only',
    apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
  },
  limits: { model: 4 }
};
const response = (message, finish_reason) =>
  Response.json({ choices: [{ message: { role: 'assistant', ...message }, finish_reason }] });
const call = (name, args) =>
  response(
    {
      tool_calls: [
        { type: 'function', id: name, function: { name, arguments: JSON.stringify(args) } }
      ]
    },
    'tool_calls'
  );

async function waitFor(read, match, message) {
  for (let i = 0; i < 100; i++) {
    const value = await read();
    if (match(value)) return value;
    await delay(25);
  }
  assert.fail(message);
}

// Separate process owns the real PostgreSQL wait; the Web process cannot release
// it until that process has answered the independent HTTP request below.
async function lockInProcess(t, key) {
  const holder = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
      import pg from 'pg';
      import { once } from 'node:events';
      const c = new pg.Client({ connectionString: process.env.OPEN_ETF_TEST_POSTGRES_URL });
      try {
        await c.connect();
        await c.query('BEGIN');
        await c.query('SELECT pg_advisory_xact_lock($1::bigint)', [process.argv[1]]);
        process.send((await c.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
        await once(process, 'message');
        await c.query('ROLLBACK');
      } finally {
        await c.end();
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
  const closed = once(holder, 'exit');
  let releaseRequested = false;
  const release = async () => {
    if (!releaseRequested) {
      releaseRequested = true;
      if (holder.connected) holder.send('release');
    }
    const [code] = await closed;
    assert.equal(code, 0);
  };
  t.after(async () => {
    if (!releaseRequested) {
      holder.kill();
      await closed;
    }
  });
  const [pid] = await Promise.race([
    once(holder, 'message'),
    closed.then(() => assert.fail('lock process stopped before acquiring its lock')),
    delay(3000).then(() => assert.fail('lock process did not become ready'))
  ]);
  assert.equal(typeof pid, 'number');
  return { pid, release };
}

test(
  'default online citation-degraded publication stays native under a separate process lock',
  {
    skip: !connectionString && 'requires disposable PostgreSQL',
    timeout: 24000
  },
  async (t) => {
    const root = resolve('test-output');
    await mkdir(root, { recursive: true });
    const projectDir = await mkdtemp(join(root, 'pg-runner-degraded-'));
    const old = {
      OPEN_ETF_AGENT_RUNTIME_STORE: process.env.OPEN_ETF_AGENT_RUNTIME_STORE,
      OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL
    };
    process.env.OPEN_ETF_AGENT_RUNTIME_STORE = 'postgres';
    process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL = connectionString;
    const observer = new pg.Client({ connectionString });
    let server, held;
    t.after(async () => {
      await held?.release();
      await observer.end();
      await server?.close();
      for (const [key, value] of Object.entries(old)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await rm(projectDir, { recursive: true, force: true });
    });
    let requests = 0;
    const launch = () =>
      startLocalGui({
        projectDir,
        processRole: 'web',
        liveConfig: toyRoute,
        env: { ETF_GUI_PROVIDER_KEY: 'only-fixture' },
        async fetchImpl(url, init) {
          assert.equal(String(url), toyRoute.gateway.endpoint);
          requests++;
          const messages = JSON.parse(init.body).messages;
          const degraded = messages
            .filter((m) => m.role === 'user')
            .at(-1)
            .content.includes('degrade-fixture');
          const results = messages
            .filter((m) => m.role === 'tool')
            .map((m) => JSON.parse(m.content).value);
          if (!results.length)
            return call('read_page', {
              documentId: 'text:' + createHash('sha256').update(source).digest('hex'),
              page: 1
            });
          if (results.length === 1)
            return call('save_report', {
              text: degraded ? body : 'A valid example [1].',
              sourceIds: [results[0].sourceId]
            });
          assert.equal(degraded, false, 'locally degraded delivery never asks the model to resend');
          return response({ content: 'The independent answer is available.' }, 'stop');
        }
      });
    await observer.connect();
    server = await launch();
    assert.equal(server.mode, 'live-research');
    const send = async (path, status, data) => {
      const result = await fetch(server.origin + path, {
        ...(data
          ? {
              method: 'POST',
              body: JSON.stringify(data),
              headers: { origin: server.origin, 'content-type': 'application/json' }
            }
          : {}),
        signal: AbortSignal.timeout(4000)
      });
      assert.equal(result.status, status, path);
      return result.json();
    };
    const workspace = await send('/api/workspace', 200);
    const create = async () =>
      '/api/conversations/' + (await send('/api/conversations', 201, {})).id;
    const input = (messageId, question) => ({
      messageId,
      question,
      sourceId: workspace.sources[0].id,
      approveLive: true
    });
    const history = async (path) => (await send(path, 200)).messages[0];
    const settle = (path) =>
      waitFor(
        () => history(path),
        (m) => m && !m.working && m.status !== 'active',
        'turn did not settle'
      );

    const independent = await create();
    await send(
      independent + '/messages',
      202,
      input('independent', 'Read the independent fixture.')
    );
    const original = await settle(independent);
    assert.equal(original.status, 'completed');

    const target = await create();
    const request = input('target', 'Read the degrade-fixture.');
    // Deliberately use a negative bigint: without the argv delimiter the
    // child interprets this valid advisory key as a Node option.
    const key = (-(randomBytes(8).readBigUInt64BE() >> 1n) - 1n).toString();
    held = await lockInProcess(t, key);
    const waiting = async () =>
      (
        await observer.query(
          'SELECT EXISTS(SELECT FROM pg_locks WHERE NOT granted AND $1=ANY(pg_blocking_pids(pid))) AS waiting',
          [held.pid]
        )
      ).rows[0].waiting;
    const publication = new EventEmitter();
    let publications = 0;
    const query = pg.Client.prototype.query;
    const hook = t.mock.method(pg.Client.prototype, 'query', function (sql, ...args) {
      if (typeof sql === 'string' && sql.startsWith('INSERT INTO publication_versions(')) {
        publications++;
        const pending = query.call(this, POSTGRES_SCOPE_LOCK, [key]);
        publication.emit('insert-attempted');
        return pending.then(() => query.call(this, sql, ...args));
      }
      return query.call(this, sql, ...args);
    });
    const bridge = t.mock.method(Atomics, 'wait', () => {
      assert.fail('default online citation-degraded output used the synchronous bridge');
    });
    try {
      const insertAttempt = once(publication, 'insert-attempted', { signal: t.signal });
      const [{ runId }] = await Promise.all([
        send(target + '/messages', 202, request),
        insertAttempt
      ]);
      await waitFor(
        waiting,
        Boolean,
        'degraded publication never entered its native PostgreSQL transaction'
      );
      assert.deepEqual(await history(independent), original);
      assert.equal(
        await waiting(),
        true,
        'other HTTP history must return before releasing the actual write'
      );
      await held.release();
      const published = await settle(target);
      assert.equal(published.status, 'completed');
      assert.equal(published.output.kind, 'degraded-answer');
      assert.equal(published.output.answer, body);
      assert.equal(published.output.report, null);
      assert.ok(published.output.warning);
      const ledger = await inspectResearchCapacity({ projectDir, runId });
      assert.deepEqual(
        ledger.requests.map(({ modelOrdinal, state }) => [modelOrdinal, state]),
        [
          [1, 'completed'],
          [2, 'completed']
        ]
      );
      const output = await readResearchOutput({ projectDir, runId });
      assert.equal(output.answer.markers[0].status, 'unverified');

      await server.close();
      server = await launch();
      assert.deepEqual(await history(target), published);
      assert.equal((await send(target + '/messages', 202, request)).runId, runId);
      const reopened = await workResearchTask({
        projectDir,
        runId,
        apiKey: 'only-fixture',
        fetchImpl() {
          assert.fail('reopening a durable degraded publication must not dispatch');
        }
      });
      assert.equal(reopened.workerStatus, 'settled');
      assert.equal(reopened.publication.revision, 1);
      assert.deepEqual(reopened.run.rootUsage, { model: 2, tool: 1 });
      assert.deepEqual(await inspectResearchCapacity({ projectDir, runId }), ledger);
      assert.equal(publications, 1);
      assert.equal(requests, 5);
      assert.equal(bridge.mock.callCount(), 0);
    } finally {
      await held.release();
      hook.mock.restore();
      bridge.mock.restore();
    }
  }
);

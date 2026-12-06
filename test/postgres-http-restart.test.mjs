import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const serverCli = fileURLToPath(new URL('../src/gui-cli.mjs', import.meta.url));
const researchCli = fileURLToPath(new URL('../src/research-cli.mjs', import.meta.url));

async function start(project, env) {
  const child = spawn(process.execPath, [serverCli, '--project', project], {
    env,
    stdio: ['ignore', 'pipe', 'ignore']
  });
  const exited = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  const lines = createInterface({ input: child.stdout });
  const deadline = setTimeout(() => child.kill('SIGKILL'), 25_000);
  try {
    const first = await lines[Symbol.asyncIterator]().next();
    assert.equal(first.done, false, 'offline HTTP process exited before becoming ready');
    const { mode, origin } = JSON.parse(first.value);
    assert.equal(mode, 'offline-demo');
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    return {
      async stop() {
        child.kill('SIGKILL');
        return exited;
      },
      async request(path, input) {
        const init =
          input === undefined
            ? {}
            : {
                method: 'POST',
                headers: { origin, 'content-type': 'application/json' },
                body: JSON.stringify(input)
              };
        return fetch(origin + path, { ...init, signal: AbortSignal.timeout(10_000) });
      }
    };
  } catch (error) {
    child.kill('SIGKILL');
    await exited;
    throw error;
  } finally {
    clearTimeout(deadline);
    lines.close();
  }
}

async function json(response, status) {
  assert.equal(response.status, status);
  return response.json();
}

test(
  'a killed PostgreSQL HTTP host reopens the original report and admission debits through a new process',
  {
    skip: process.env.OPEN_ETF_TEST_POSTGRES_URL
      ? false
      : 'requires an isolated PostgreSQL test database',
    timeout: 110_000
  },
  async () => {
    const project = await mkdtemp(join(tmpdir(), 'open-etf-http-pg-'));
    const env = {
      PATH: process.env.PATH,
      HOME: project,
      OPEN_ETF_AGENT_RUNTIME_STORE: 'postgres',
      OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: process.env.OPEN_ETF_TEST_POSTGRES_URL
    };
    let server;
    try {
      server = await start(project, env);
      const workspace = await json(await server.request('/api/workspace'), 200);
      const conversation = await json(await server.request('/api/conversations', {}), 201);
      const path = '/api/conversations/' + conversation.id;
      const input = {
        messageId: 'cold-turn',
        question: 'Read the synthetic fee fixture.',
        sourceId: workspace.sources[0].id
      };
      const submitted = await json(await server.request(path + '/messages', input), 202);
      let message;
      const deadline = Date.now() + 35_000;
      do {
        const history = await json(await server.request(path), 200);
        [message] = history.messages;
        if (message?.status === 'completed') break;
        assert.ok(
          !['failed', 'cancelled'].includes(message?.status),
          'synthetic run ended before publication'
        );
        await sleep(100);
      } while (Date.now() < deadline);
      assert.equal(message?.status, 'completed');
      assert.equal(message.runId, submitted.runId);
      const report = message.output.report;
      assert.equal(createHash('sha256').update(report.text).digest('hex'), report.sha256);
      const ledger = async () =>
        JSON.parse(
          (
            await exec(
              process.execPath,
              [researchCli, 'capacity', 'inspect', '--project', project, '--run', submitted.runId],
              { env, timeout: 12_000 }
            )
          ).stdout
        );
      const before = await ledger();
      assert.deepEqual(
        before.requests.map((entry) => [entry.runId, entry.modelOrdinal, entry.state]),
        [1, 2, 3].map((index) => [submitted.runId, index, 'completed'])
      );

      assert.equal((await server.stop()).signal, 'SIGKILL');
      server = await start(project, env);
      const history = await json(await server.request(path), 200);
      assert.deepEqual(history.messages, [message]);
      const attachment = await server.request(path + '/messages/' + input.messageId + '/report.md');
      assert.equal(attachment.status, 200);
      assert.equal(await attachment.text(), report.text);
      assert.equal(
        (await json(await server.request(path + '/messages', input), 202)).runId,
        submitted.runId
      );
      assert.deepEqual(await ledger(), before);
      const files = await readdir(project, { recursive: true });
      assert.deepEqual(
        files.filter((name) => /\.(?:sqlite3?|db)(?:-(?:wal|shm|journal))?$/i.test(name)),
        []
      );
    } finally {
      try {
        await server?.stop();
      } finally {
        await rm(project, { recursive: true, force: true });
      }
    }
  }
);

import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import pg from 'pg';
import { postgresOwnerScope, postgresScopeLockKey } from '../src/postgres/owner-scope.mts';

const exec = promisify(execFile);
const serverCli = fileURLToPath(new URL('../src/gui-cli.mjs', import.meta.url));
const researchCli = fileURLToPath(new URL('../src/research-cli.mjs', import.meta.url));

async function start(
  project,
  env,
  {
    fixturePause = false,
    ownerFreeform = false,
    openAIFirst = false,
    pauseFinalDispatch = false
  } = {}
) {
  // Add a wait only to the offline fixture's model, not to application,
  // transaction, or HTTP code. The real CLI and runtime still claim the Run.
  const guiModule = new URL('../src/gui-host/server.mts', import.meta.url).href;
  // Keep the public entry point; inject barriers only into its implementation,
  // not into the re-export shim or a database/HTTP transport.
  const guiImplementation = new URL('../src/gui-host/server.mts', import.meta.url).href;
  const loader = `
    import { registerHooks } from 'node:module';
    registerHooks({ load(url, context, nextLoad) {
      const loaded = nextLoad(url, context);
      if (url !== ${JSON.stringify(guiImplementation)}) return loaded;
      const source = typeof loaded.source === 'string' ? loaded.source : Buffer.from(loaded.source).toString();
      const boundary = 'const results = messages.filter(';
      if (source.split(boundary).length !== 2) throw new Error('offline fixture boundary changed');
      return { ...loaded, source: source.replace(boundary, 'await pauseFixture();' + boundary) + \`
        import { mkdir, mkdtemp, stat } from 'node:fs/promises';
        import { setTimeout as sleep } from 'node:timers/promises';
        async function pauseFixture() {
          const exists = async (name) => {
            try { return (await stat(join(process.env.HOME, name))).isDirectory(); }
            catch (e) { if (e.code === 'ENOENT') return false; throw e; }
          };
          if (!(await exists('pause-fixture'))) return;
          await mkdtemp(join(process.env.HOME, 'fixture-dispatch-'));
          await mkdir(join(process.env.HOME, 'fixture-waiting'), { recursive: true });
          while (!(await exists('release-fixture'))) await sleep(20);
          await mkdir(join(process.env.HOME, 'fixture-returning'), { recursive: true });
        }
      \` };
    }});
  `;
  const preload = fixturePause
    ? ['--import', 'data:text/javascript;base64,' + Buffer.from(loader).toString('base64')]
    : [];
  const ownerFixture = `
    import { registerHooks } from 'node:module';
    import { mkdir, mkdtemp, stat } from 'node:fs/promises';
    import { join } from 'node:path';
    import { setTimeout as sleep } from 'node:timers/promises';
    import assert from 'node:assert/strict';
    const admissionModule = ${JSON.stringify(new URL('../src/admission/owner.mts', import.meta.url).href)};
    if (${pauseFinalDispatch}) registerHooks({ load(url, context, nextLoad) {
      const loaded = nextLoad(url, context);
      if (url !== admissionModule && url !== ${JSON.stringify(guiImplementation)}) return loaded;
      const source = typeof loaded.source === 'string' ? loaded.source : Buffer.from(loaded.source).toString();
      if (url !== admissionModule) {
        const cancel = '        const result = await cancelMessage(conversationId, messageId);';
        if (source.split(cancel).length !== 2) throw new Error('cancel fixture boundary changed');
        return { ...loaded, source: source.replace(cancel, '        await globalThis.observeOwnerCancel(messageId);\\n' + cancel) };
      }
      const boundary = '          if (postgres === undefined) {\\n            await transition(requestId, reservation,';
      if (source.split(boundary).length !== 2) throw new Error('dispatch fixture boundary changed');
      return { ...loaded, source: source.replace(boundary, '          await globalThis.pauseOwnerDispatch();\\n' + boundary) };
    }});
    const hasMarker = async (name) => {
      try { return (await stat(join(process.env.HOME, name))).isDirectory(); }
      catch (e) { if (e.code === 'ENOENT') return false; throw e; }
    };
    globalThis.observeOwnerCancel = async (id) => {
      if (id === 'dispatch-cancel') await mkdir(join(process.env.HOME, 'owner-cancel-entered'));
    };
    globalThis.pauseOwnerDispatch = async () => {
      if (!(await hasMarker('pause-owner-dispatch'))) return;
      await mkdir(join(process.env.HOME, 'owner-dispatch-admitted'), { recursive: true });
      while (!(await hasMarker('release-owner-dispatch'))) await sleep(15);
    };
    const { startLocalGui } = await import(${JSON.stringify(guiModule)});
    const preferOpenAI = ${openAIFirst};
    const goEndpoint = 'https://opencode.ai/inference/go/openai/v1/chat/completions';
    const openAIEndpoint = 'https://api.openai.com/v1/responses';
    globalThis.fetch = () => { throw new Error('The fixture has no external transport'); };
    const server = await startLocalGui({
      projectDir: process.argv[1],
      liveConfig: {
        gateway: {
          provider: 'opencode-go-owner',
          endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
          model: 'synthetic-owner-lock',
          apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
        },
        limits: { model: 2 },
        ...(preferOpenAI ? {
          chatFirstHop: 'openai-responses@1',
          openAIBackup: { profile: 'owner-gpt-6-1-terra@1', maxOutputTokens: 2048, maxAttempts: 8 }
        } : {})
      },
      env: { ...process.env, ETF_GUI_PROVIDER_KEY: 'fixture-not-secret',
        ...(preferOpenAI ? { ETF_OPENAI_API_KEY: 'fixture-openai-not-secret' } : {}) },
      fetchImpl: async (url, { body, method }) => {
        // Both synthetic adapters are healthy. Observe only a closed transport label,
        // never a prompt, response, credential or user identifier.
        const responses = String(url) === openAIEndpoint;
        assert.ok((preferOpenAI && responses) || String(url) === goEndpoint);
        if (preferOpenAI && method === 'HEAD') {
          assert.equal(String(url), goEndpoint);
          assert.equal(body, undefined);
          await mkdtemp(join(process.env.HOME, 'route-probe-'));
          return new Response(null, { status: 405 });
        }
        assert.equal(method, 'POST');
        if (preferOpenAI)
          await mkdtemp(join(process.env.HOME, responses ? 'route-responses-' : 'route-go-'));
        const payload = JSON.parse(body);
        const question = (responses ? payload.input : payload.messages)
          .findLast((m) => m.role === 'user').content.split(String.fromCharCode(10))[0];
        if (question === 'Synthetic turn occupy-slot') {
          await mkdir(join(process.env.HOME, 'slot-occupied'));
          for (;;) {
            try { await stat(join(process.env.HOME, 'release-slot')); break; }
            catch (e) { if (e.code !== 'ENOENT') throw e; }
            await sleep(20);
          }
        }
        if (question === 'Synthetic turn dispatch-cancel')
          await mkdtemp(join(process.env.HOME, 'dispatch-cancel-post-'));
        if (responses) {
          assert.equal(payload.model, 'gpt-6.1-terra');
          return Response.json({ object: 'response', model: 'gpt-6.1-terra', status: 'completed',
            output: [{ type: 'message', role: 'assistant', status: 'completed',
              content: [{ type: 'output_text', text: 'Fixture response: ' + question }] }] });
        }
        return Response.json({ choices: [{
          message: { role: 'assistant', content: 'Fixture response: ' + question },
          finish_reason: 'stop'
        }] });
      }
    });
    console.log(JSON.stringify({mode: 'live-research', origin: server.origin}));
  `;
  const args = ownerFreeform
    ? ['--input-type=module', '-e', ownerFixture, project]
    : [...preload, serverCli, '--project', project];
  const child = spawn(process.execPath, args, {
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
    assert.equal(mode, ownerFreeform ? 'live-research' : 'offline-demo');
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
      assert.equal(history.messages.length, 1);
      // Publication can be durable before the old process releases its
      // in-memory work slot. Never require that slot to survive a SIGKILL.
      const { working: beforeWorking, ...beforeHistory } = message;
      const { working: afterWorking, ...afterHistory } = history.messages[0];
      assert.equal(typeof beforeWorking, 'boolean');
      assert.equal(afterWorking, false);
      assert.deepEqual(afterHistory, beforeHistory);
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

// Keep the passing waiting-to-start case in its existing CI gate. The
// running case is independently opt-in until the live writer is migrated.
for (const running of [false, true]) {
  const flag = running ? 'OPEN_ETF_TEST_ASYNC_RUNNING_HTTP_GATE' : 'OPEN_ETF_TEST_ASYNC_HTTP_GATE';
  if (process.env[flag] !== '1') continue;
  test(
    running
      ? 'the real GUI responds to independent history while cancelling a running turn under a Session lock'
      : 'the real GUI responds to an independent history request while cancel waits on a Session lock',
    {
      timeout: 60_000
    },
    async () => {
      const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;
      assert.ok(
        connectionString,
        'the opt-in migration gate needs an isolated PostgreSQL test URL'
      );
      const project = await mkdtemp(join(tmpdir(), 'open-etf-http-cancel-'));
      const env = {
        PATH: process.env.PATH,
        HOME: project,
        OPEN_ETF_AGENT_RUNTIME_STORE: 'postgres',
        OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: connectionString
      };
      const blocker = new pg.Client({ connectionString, connectionTimeoutMillis: 5000 });
      const observer = new pg.Client({ connectionString, connectionTimeoutMillis: 5000 });
      let server,
        cancelling,
        duplicateCancellation,
        locked = false;
      try {
        server = await start(project, env, { fixturePause: running });
        const workspace = await json(await server.request('/api/workspace'), 200);
        const owner = await json(await server.request('/api/conversations', {}), 201);
        const other = await json(await server.request('/api/conversations', {}), 201);
        const path = '/api/conversations/' + owner.id;
        const otherPath = '/api/conversations/' + other.id;
        const input = {
          messageId: 'cancel-lock-turn',
          question: 'Read the synthetic fee fixture.',
          sourceId: workspace.sources[0].id
        };
        const complete = async (conversationPath, messageInput) => {
          const submitted = await json(
            await server.request(conversationPath + '/messages', messageInput),
            202
          );
          const deadline = Date.now() + 25_000;
          let message;
          do {
            [message] = (await json(await server.request(conversationPath), 200)).messages;
            if (message?.status === 'completed' && !message.working) break;
            assert.ok(!['failed', 'cancelled'].includes(message?.status));
            await sleep(75);
          } while (Date.now() < deadline);
          assert.equal(
            message?.status,
            'completed',
            'fixture model must finish before testing the lock'
          );
          assert.equal(message.working, false, 'the independent fixture worker has retired');
          assert.equal(message.runId, submitted.runId);
          return message;
        };
        // Submit in a separate process so this active, durable turn has no
        // running GUI worker. It must still be cancellable by the real Web host.
        const conversationModule = new URL('../src/conversation/service.mts', import.meta.url).href;
        const { stdout } = await exec(
          process.execPath,
          [
            '--input-type=module',
            '-e',
            'import { submitConversationMessage } from ' +
              JSON.stringify(conversationModule) +
              '; console.log(JSON.stringify(await submitConversationMessage(JSON.parse(process.argv[1]))));',
            JSON.stringify({
              projectDir: project,
              conversationId: owner.id,
              messageId: input.messageId,
              text: input.question,
              sourceManifestSha256: input.sourceId
            })
          ],
          { env }
        );
        const message = JSON.parse(stdout);
        assert.equal(message.status, 'active');
        const initial = (await json(await server.request(path), 200)).messages[0];
        assert.equal(initial.status, 'active');
        assert.equal(initial.working, false);
        const otherMessage = await complete(otherPath, { ...input, messageId: 'independent-turn' });
        assert.notEqual(message.runId, otherMessage.runId);
        assert.equal(typeof otherMessage.output?.report?.text, 'string');
        if (running) {
          await mkdir(join(project, 'pause-fixture'));
          await json(
            await server.request(path + '/messages/' + input.messageId + '/work', {}),
            202
          );
          const observedDebut = join(project, 'fixture-waiting');
          const deadline = Date.now() + 8000;
          let waiting = false;
          while (Date.now() < deadline) {
            try {
              waiting = (await stat(observedDebut)).isDirectory();
            } catch (error) {
              if (error.code !== 'ENOENT') throw error;
            }
            if (waiting) break;
            await sleep(20);
          }
          assert.ok(waiting, 'real runtime must reach the first fixture model dispatch');
          const [turn] = (await json(await server.request(path), 200)).messages;
          assert.equal(turn.status, 'active');
          assert.equal(turn.working, true);
        }
        assert.match(workspace.projectId, /^[a-f0-9-]{36}$/);
        const scope = createHash('sha256')
          .update(JSON.stringify([workspace.projectId, 'session', message.runId]))
          .digest();
        const key = scope.readBigInt64BE().toString();
        await Promise.all([blocker.connect(), observer.connect()]);
        await blocker.query('BEGIN');
        locked = true;
        const {
          rows: [{ pid }]
        } = await blocker.query('SELECT pg_backend_pid() AS pid');
        await blocker.query('SELECT pg_advisory_xact_lock($1::bigint)', [key]);
        const isBlocked = async () =>
          (
            await observer.query(
              `SELECT EXISTS (
      SELECT 1 FROM pg_stat_activity w WHERE $1::integer = ANY(pg_blocking_pids(w.pid))
    ) AS value`,
              [pid]
            )
          ).rows[0].value;
        let early;
        cancelling = server.request(path + '/messages/' + input.messageId + '/cancel', {}).then(
          (response) => (early = { response }),
          (error) => (early = { error })
        );
        const waitDeadline = Date.now() + 3000;
        let observed = await isBlocked();
        while (!observed && !early && Date.now() < waitDeadline) {
          await sleep(15);
          observed = await isBlocked();
        }
        assert.equal(
          observed,
          true,
          'first confirm that the real HTTP cancellation is waiting in PostgreSQL' +
            (early?.response ? '; cancellation already returned HTTP ' + early.response.status : '')
        );
        duplicateCancellation = server
          .request(path + '/messages/' + input.messageId + '/cancel', {})
          .then(
            (response) => ({ response }),
            (error) => ({ error })
          );
        if (running) await mkdir(join(project, 'release-fixture'));
        const deadlineForHistory = AbortSignal.timeout(1500);
        const second = (async () => {
          if (running) {
            const returning = join(project, 'fixture-returning');
            // The same Web process must resume its model while cancellation is
            // queued. Let the Runtime continue before asking for history, so
            // this check also catches a synchronous checkpoint after model return.
            while (!deadlineForHistory.aborted) {
              try {
                await stat(returning);
                break;
              } catch (error) {
                if (error.code !== 'ENOENT') throw error;
              }
              await sleep(15, undefined, { signal: deadlineForHistory });
            }
            deadlineForHistory.throwIfAborted();
          }
          return server.request(otherPath);
        })().then(
          (response) => ({ response }),
          (error) => ({ error })
        );
        const outcome = await Promise.race([
          second,
          sleep(1500, { timedOut: true }, { ref: false })
        ]);
        assert.equal(
          outcome.timedOut,
          undefined,
          'independent history must respond after releasing the model and before unlocking PostgreSQL'
        );
        assert.notEqual(
          outcome.error?.name,
          'AbortError',
          'the model fixture must be able to return while cancellation waits in PostgreSQL'
        );
        assert.ifError(outcome.error);
        assert.deepEqual((await json(outcome.response, 200)).messages, [otherMessage]);
        assert.equal(
          await isBlocked(),
          true,
          'the first request was still blocked when the second completed'
        );
        const competing = server.request(path + '/messages/' + input.messageId + '/work', {}).then(
          (response) => ({ response }),
          (error) => ({ error })
        );
        const competingResult = await Promise.race([competing, sleep(1500, null, { ref: false })]);
        assert.ok(competingResult, 'competing Web write must not wait on the synchronous bridge');
        assert.ifError(competingResult.error);
        assert.deepEqual(await json(competingResult.response, 409), { error: 'GUI_WORKER_BUSY' });
        await blocker.query('ROLLBACK');
        locked = false;
        const cancelled = await cancelling;
        assert.ifError(cancelled.error);
        assert.deepEqual(await json(cancelled.response, 200), { status: 'cancelled' });
        const duplicate = await duplicateCancellation;
        assert.ifError(duplicate.error);
        assert.deepEqual(await json(duplicate.response, 200), { status: 'cancelled' });
        if (running) {
          const deadline = Date.now() + 8000;
          let retired = false;
          while (Date.now() < deadline) {
            const [turn] = (await json(await server.request(path), 200)).messages;
            assert.equal(turn.status, 'cancelled');
            if (!turn.working) {
              retired = true;
              break;
            }
            await sleep(20);
          }
          assert.ok(retired, 'the held worker must retire without completing the cancelled turn');
        }
        const settled = (await json(await server.request(path), 200)).messages;
        assert.equal(settled.length, 1);
        assert.equal(settled[0].runId, message.runId);
        assert.equal(settled[0].status, 'cancelled');
        await json(
          await server.request(path + '/messages/' + input.messageId + '/cancel', {}),
          200
        );
        assert.deepEqual((await json(await server.request(path), 200)).messages, settled);
        if (running) {
          assert.equal(
            (await readdir(project)).filter((name) => name.startsWith('fixture-dispatch-')).length,
            1,
            'cancelling the turn must not replay its model call'
          );
          await server.stop();
          server = await start(project, env);
          assert.deepEqual((await json(await server.request(path), 200)).messages, settled);
          assert.deepEqual((await json(await server.request(otherPath), 200)).messages, [
            otherMessage
          ]);
        }
      } finally {
        try {
          if (locked) await blocker.query('ROLLBACK');
          await cancelling;
          await duplicateCancellation;
        } finally {
          try {
            await Promise.all([blocker.end(), observer.end(), server?.stop()]);
          } finally {
            await rm(project, { recursive: true, force: true });
          }
        }
      }
    }
  );
}

// Opt in separately: this exercises new-turn admission, not cancellation.
// The model transport is always synthetic, including in the live-config branch.
const ownerGate = process.env.OPEN_ETF_TEST_ASYNC_OWNER_HTTP_GATE === '1';
const ownerSmoke = process.env.OPEN_ETF_TEST_OWNER_HTTP_SMOKE === '1';
const openAIFirst = process.env.OPEN_ETF_TEST_OWNER_OPENAI_FIRST === '1';
if (ownerGate || ownerSmoke) {
  test(
    'Owner freeform history remains responsive while a new turn waits on its Admission owner',
    {
      timeout: 55_000
    },
    async (t) => {
      const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;
      if (ownerGate) assert.ok(connectionString, 'requires an isolated PostgreSQL test database');
      const project = await mkdtemp(join(tmpdir(), 'open-etf-http-owner-'));
      const env = {
        PATH: process.env.PATH,
        HOME: project,
        ...(ownerGate
          ? {
              OPEN_ETF_AGENT_RUNTIME_STORE: 'postgres',
              OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: connectionString
            }
          : {})
      };
      const blocker = ownerGate
        ? new pg.Client({ connectionString, connectionTimeoutMillis: 5000 })
        : null;
      const observer = ownerGate
        ? new pg.Client({ connectionString, connectionTimeoutMillis: 5000 })
        : null;
      let server,
        slotHost,
        pending,
        cancellingDispatch,
        locked = false;
      const eventually = async (read, label, within = 8000) => {
        const deadline = Date.now() + within;
        do {
          const result = await read();
          if (result) return result;
          await sleep(25);
        } while (Date.now() < deadline);
        assert.fail(label);
      };
      try {
        server = await start(project, env, {
          ownerFreeform: true,
          openAIFirst,
          pauseFinalDispatch: ownerGate && !openAIFirst
        });
        const workspace = await json(await server.request('/api/workspace'), 200);
        const newConversation = async (host = server) =>
          '/api/conversations/' +
          (await json(await host.request('/api/conversations', {}), 201)).id;
        const first = await newConversation(),
          independent = await newConversation();
        const inputFor = (messageId) => ({ messageId, question: 'Synthetic turn ' + messageId });
        const read = async (path, host = server) =>
          (await json(await host.request(path), 200)).messages;
        const ready = (path, host = server) =>
          eventually(async () => {
            const [message] = await read(path, host);
            assert.notEqual(message?.status, 'failed', 'synthetic Owner turn unexpectedly failed');
            return message?.status === 'completed' && !message.working ? message : null;
          }, 'synthetic Owner turn did not complete');
        await json(await server.request(independent + '/messages', inputFor('prior')), 202);
        const prior = await ready(independent);
        assert.equal(prior.output.answer, 'Fixture response: Synthetic turn prior');
        const checkHops = async (count) => {
          const hops = (await readdir(project)).filter((name) => name.startsWith('route-'));
          assert.equal(hops.length, count);
          assert.ok(hops.every((name) => name.startsWith('route-responses-')));
        };
        if (openAIFirst) {
          await checkHops(1);
          t.diagnostic('owner_http_first_hop openai-responses posts=1');
        }

        let isBlocked, lockKey, scope;
        const baselineMs = [];
        if (ownerGate) {
          for (let count = 0; count < 3; count++) {
            const start = performance.now();
            assert.deepEqual(await read(independent), [prior]);
            baselineMs.push(Math.round(performance.now() - start));
          }
        }
        if (ownerGate) {
          const [registration, ...others] = await readdir(join(project, 'admission-owners'));
          assert.match(registration, /^endpoint-[a-f0-9]{64}\.json$/);
          assert.deepEqual(others, []);
          scope = postgresOwnerScope(
            {
              workspace: workspace.projectId,
              // Routing chooses Responses before enqueue, so the Go
              // registration is not the queue owner for an OpenAI-first turn.
              namespace: openAIFirst ? 'owner-openai-gpt-6-1-terra-1' : registration.slice(0, -5)
            },
            'admission'
          );
          await Promise.all([blocker.connect(), observer.connect()]);
          await observer.query("SELECT set_config('open_etf_runtime.scope', $1, false)", [scope]);
          const priorOwner = await observer.query(
            "SELECT EXISTS (SELECT 1 FROM open_etf_runtime.requests WHERE scope=$1 AND run_id=$2 AND state='completed') AS value",
            [scope, prior.runId]
          );
          assert.equal(
            priorOwner.rows[0].value,
            true,
            'selected lock scope did not own prior turn'
          );
          await blocker.query('BEGIN');
          locked = true;
          const {
            rows: [{ pid }]
          } = await blocker.query('SELECT pg_backend_pid() AS pid');
          lockKey = postgresScopeLockKey(scope);
          await blocker.query('SELECT pg_advisory_xact_lock($1::bigint)', [lockKey]);
          isBlocked = async () =>
            (
              await observer.query(
                'SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE $1::integer = ANY(pg_blocking_pids(pid))) AS value',
                [pid]
              )
            ).rows[0].value;
        }

        pending = server.request(first + '/messages', inputFor('contended')).then(
          (response) => ({ response }),
          (error) => ({ error })
        );
        if (ownerGate) {
          await eventually(
            isBlocked,
            'did not observe a real Owner request waiting on the Admission lock',
            4000
          );
          const historyStart = performance.now();
          const readUnderLock = read(independent).then(
            (messages) => ({ messages, historyMs: Math.round(performance.now() - historyStart) }),
            (error) => ({ error })
          );
          // Hold the test lock longer only to measure the pending request. The
          // 1.5 s gate below is unchanged; completion after release cannot pass.
          const beforeRelease = await Promise.race([
            readUnderLock,
            sleep(3000, null, { ref: false })
          ]);
          const waitingAtRelease = await isBlocked();
          const heldMs = Math.round(performance.now() - historyStart);
          await blocker.query('ROLLBACK');
          locked = false;
          const measured = beforeRelease ?? (await readUnderLock);
          assert.ifError(measured.error);
          assert.deepEqual(measured.messages, [prior]);
          t.diagnostic(
            'owner_http_timing_ms ' +
              JSON.stringify({
                baselineMs,
                heldMs,
                historyMs: measured.historyMs,
                completedWhileLocked: beforeRelease !== null && waitingAtRelease,
                waitingAtRelease
              })
          );
          assert.equal(
            waitingAtRelease,
            true,
            'the test writer must still be waiting before unlock'
          );
          assert.ok(
            beforeRelease !== null && measured.historyMs <= 1500,
            'independent history exceeded 1.5 seconds under the Admission lock'
          );
        }
        const submitted = await pending;
        assert.ifError(submitted.error);
        const { runId } = await json(submitted.response, 202);
        const completed = await ready(first);
        assert.equal(completed.runId, runId);
        assert.equal(completed.output.answer, 'Fixture response: Synthetic turn contended');
        assert.deepEqual(await read(first), [completed]);
        if (ownerGate) {
          // The original probe waits during enqueue. Occupy the only slot and
          // independently see the second ticket in PostgreSQL before taking the
          // lock, so this phase exercises the already-queued acquire loop.
          // The Web process allows only one active turn by default. Occupy
          // the shared PostgreSQL slot from another host for the same workspace,
          // leaving the Web process under test free to submit and read history.
          slotHost = await start(project, env, { ownerFreeform: true, openAIFirst });
          const occupied = await newConversation(slotHost),
            queued = await newConversation();
          await json(await slotHost.request(occupied + '/messages', inputFor('occupy-slot')), 202);
          await eventually(async () => {
            try {
              return (await stat(join(project, 'slot-occupied'))).isDirectory();
            } catch (error) {
              if (error.code !== 'ENOENT') throw error;
              return false;
            }
          }, 'first turn did not occupy the sole model slot');
          const second = await json(
            await server.request(queued + '/messages', inputFor('waiting-slot')),
            202
          );
          await eventually(
            async () =>
              (
                await observer.query(
                  "SELECT EXISTS (SELECT 1 FROM open_etf_runtime.requests WHERE scope=$1 AND run_id=$2 AND state='queued') AS value",
                  [scope, second.runId]
                )
              ).rows[0].value,
            'the FIFO ticket was not durably queued before locking'
          );
          await blocker.query('BEGIN');
          locked = true;
          await blocker.query('SELECT pg_advisory_xact_lock($1::bigint)', [lockKey]);
          await eventually(
            isBlocked,
            'did not observe the queued FIFO writer waiting on its lock',
            4000
          );
          const started = performance.now();
          const outcome = await Promise.race([
            read(independent).then((messages) => ({ messages })),
            sleep(1500, null, { ref: false })
          ]);
          const stillWaiting = await isBlocked();
          assert.ok(outcome, 'independent history exceeded 1.5 seconds during FIFO acquisition');
          assert.deepEqual(outcome.messages, [prior]);
          assert.equal(stillWaiting, true);
          t.diagnostic('owner_fifo_history_ms ' + Math.round(performance.now() - started));
          await blocker.query('ROLLBACK');
          locked = false;
          await mkdir(join(project, 'release-slot'));
          assert.equal(
            (await ready(occupied, slotHost)).output.answer,
            'Fixture response: Synthetic turn occupy-slot'
          );
          const resumed = await ready(queued);
          assert.equal(resumed.runId, second.runId);
          assert.equal(resumed.output.answer, 'Fixture response: Synthetic turn waiting-slot');
          assert.deepEqual(await read(queued), [resumed]);
        }
        if (ownerGate && !openAIFirst) {
          // Park the original Web process after enqueue/acquire and before its real
          // final transaction. The database locks, Cancel and History are unmodified.
          const active = await newConversation();
          await mkdir(join(project, 'pause-owner-dispatch'));
          const admitted = await json(
            await server.request(active + '/messages', inputFor('dispatch-cancel')),
            202
          );
          await eventually(
            () => stat(join(project, 'owner-dispatch-admitted')).catch(() => null),
            'fixture did not reach the final dispatch boundary'
          );
          await blocker.query('BEGIN');
          locked = true;
          await blocker.query("SELECT set_config('open_etf_runtime.scope', $1, true)", [scope]);
          const ticket = await blocker.query(
            "SELECT request_id FROM open_etf_runtime.requests WHERE scope=$1 AND run_id=$2 AND state='admitted' FOR UPDATE",
            [scope, admitted.runId]
          );
          assert.equal(ticket.rowCount, 1);
          await mkdir(join(project, 'release-owner-dispatch'));
          await eventually(async () => {
            const result = await observer.query(
              'SELECT pid FROM pg_stat_activity WHERE $1::integer = ANY(pg_blocking_pids(pid))',
              [blocker.processID]
            );
            return result.rows[0]?.pid;
          }, 'did not see final dispatch wait on the held ticket');
          const sessionKey = postgresScopeLockKey(
            postgresOwnerScope(
              { workspace: workspace.projectId, namespace: admitted.runId },
              'session'
            )
          );
          const {
            rows: [proof]
          } = await observer.query('SELECT pg_try_advisory_xact_lock($1::bigint) AS acquired', [
            sessionKey
          ]);
          assert.equal(proof.acquired, false, 'dispatch must hold the real Session fence');
          cancellingDispatch = server.request(active + '/messages/dispatch-cancel/cancel', {}).then(
            (response) => ({ response }),
            (error) => ({ error })
          );
          await eventually(
            () => stat(join(project, 'owner-cancel-entered')).catch(() => null),
            'same-run Cancel did not reach the Web handler while dispatch held the Session lock',
            2000
          );
          let cancelReturned = false;
          void cancellingDispatch.then(() => {
            cancelReturned = true;
          });
          const started = performance.now();
          const independentRead = read(independent).then(
            (messages) => ({ messages, elapsed: Math.round(performance.now() - started) }),
            (error) => ({ error })
          );
          const whileLocked = await Promise.race([
            independentRead,
            sleep(1500, null, { ref: false })
          ]);
          assert.ok(
            whileLocked,
            'final dispatch and same-run Cancel blocked independent history for 1.5 seconds'
          );
          assert.ifError(whileLocked.error);
          assert.deepEqual(whileLocked.messages, [prior]);
          assert.ok(whileLocked.elapsed <= 1500);
          assert.equal(await isBlocked(), true, 'history must return before releasing the ticket');
          assert.equal(
            cancelReturned,
            false,
            'Cancel must not claim completion before releasing the ticket'
          );
          t.diagnostic('owner_final_dispatch_history_ms ' + whileLocked.elapsed);
          await blocker.query('ROLLBACK');
          locked = false;
          const cancelled = await cancellingDispatch;
          assert.ifError(cancelled.error);
          assert.ok([200, 409].includes(cancelled.response.status));
          const terminal = await eventually(async () => {
            const [turn] = await read(active);
            return turn && !turn.working && ['completed', 'cancelled'].includes(turn.status)
              ? turn
              : null;
          }, 'the original dispatch/cancel race did not reach a durable terminal result');
          assert.equal(terminal.runId, admitted.runId);
          assert.ok(
            (await readdir(project)).filter((name) => name.startsWith('dispatch-cancel-post-'))
              .length <= 1
          );
          assert.equal((await read(active)).length, 1);
        }
        await server.stop();
        server = await start(project, env, { ownerFreeform: true, openAIFirst });
        assert.deepEqual(await read(first), [completed]);
        if (openAIFirst) await checkHops(ownerGate ? 4 : 2);
      } finally {
        if (locked) await blocker.query('ROLLBACK').catch(() => {});
        if (slotHost) await slotHost.stop();
        await server?.stop();
        await pending;
        await cancellingDispatch;
        await Promise.allSettled([blocker?.end(), observer?.end()]);
        await rm(project, { recursive: true, force: true });
      }
    }
  );
}

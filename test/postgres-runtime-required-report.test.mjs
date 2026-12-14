import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import pg from 'pg';
import { startLocalGui } from '../src/gui-host/server.mts';
import {
  inspectResearchCapacity,
  inspectResearchTask,
  workResearchTask
} from '../src/research-project/project.mts';
import { POSTGRES_SCOPE_LOCK } from '../src/postgres/owner-scope.mts';
import {
  OPENCODE_GO_CURRENT_ENDPOINT,
  OPENCODE_GO_OWNER_PROVIDER
} from '../src/providers/chat.mts';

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

const source = await readFile(new URL('../src/gui/etf-fees.md', import.meta.url));
const pdf = JSON.parse(await readFile(new URL('../fixtures/local-pdf.json', import.meta.url)));
const choice = (message, finish_reason) =>
  Response.json({ choices: [{ message: { role: 'assistant', ...message }, finish_reason }] });
const call = (name, args) =>
  choice(
    {
      tool_calls: [
        { type: 'function', id: name, function: { name, arguments: JSON.stringify(args) } }
      ]
    },
    'tool_calls'
  );
const cases = [
  ['offline fixture', true],
  ['offline fixture', false],
  ['online source picker', true],
  ['online source picker', false],
  ['online Owner PDF', true]
];

for (const [mode, publicationCommitted] of cases) {
  const live = mode !== 'offline fixture';
  const ownerPdf = mode === 'online Owner PDF';
  test(
    `required-report GUI waits natively and proves or rejects the original first receipt (${mode}; ${publicationCommitted ? 'committed' : 'rolled back'})`,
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
      const gateway = {
        provider: ownerPdf ? OPENCODE_GO_OWNER_PROVIDER : 'fixture-compatible-adapter',
        endpoint: ownerPdf
          ? OPENCODE_GO_CURRENT_ENDPOINT
          : 'https://api.invalid/v1/chat/completions',
        model: ownerPdf ? 'glm-5.3-flash' : 'test-only',
        apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
      };
      let providerRequests = 0;
      const answer = live ? 'Saved the synthetic report.' : '演练报告已保存。';
      const launch = () =>
        startLocalGui({
          projectDir,
          processRole: 'web',
          ...(live
            ? {
                env: {
                  ETF_GUI_PROVIDER_KEY: 'fixture-only',
                  ...(ownerPdf ? { ETF_GUI_CONCURRENT_ADMISSION: '1' } : {})
                },
                liveConfig: { gateway, limits: { model: 4 } },
                async fetchImpl(url, req) {
                  assert.equal(String(url), gateway.endpoint);
                  providerRequests++;
                  const body = JSON.parse(req.body);
                  const tools = body.tools.map((entry) => entry.function.name);
                  const results = body.messages
                    .filter((m) => m.role === 'tool')
                    .map((m) => JSON.parse(m.content).value);
                  assert.ok(tools.includes('save_report'));
                  if (ownerPdf) {
                    assert.ok(tools.includes('read_pdf_page'));
                    assert.ok(!tools.includes('public_web_read'));
                  }
                  if (!results.length)
                    return ownerPdf
                      ? call('read_pdf_page', { page: 1 })
                      : call('read_page', {
                          documentId: 'text:' + createHash('sha256').update(source).digest('hex'),
                          page: 1
                        });
                  if (results.length === 1)
                    return call('save_report', {
                      text:
                        '# Synthetic source-backed report\n\n' + results[0].text.trim() + ' [1]',
                      sourceIds: [results[0].sourceId]
                    });
                  return choice({ content: answer }, 'stop');
                }
              }
            : {})
        });
      server = await launch();
      assert.equal(server.mode, live ? 'live-research' : 'offline-demo');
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
      const input = async (path, messageId) => {
        const request = { messageId, question: 'Read the synthetic fixture.' };
        if (ownerPdf) {
          const attachment = await fetch(server.origin + path + '/pdf', {
            method: 'POST',
            headers: {
              origin: server.origin,
              'content-type': 'application/pdf',
              'x-pdf-name': 'source.pdf'
            },
            body: Buffer.from(pdf.documents.text.base64, 'base64'),
            signal: AbortSignal.timeout(8000)
          });
          assert.equal(attachment.status, 201);
          return {
            ...request,
            attachmentId: (await attachment.json()).id,
            researchDepth: 'standard'
          };
        }
        return {
          ...request,
          sourceId: workspace.sources[0].id,
          ...(live ? { approveLive: true } : {})
        };
      };
      const history = async (path) => (await send(path, 200)).messages[0];
      const settled = (path) =>
        waitFor(
          () => history(path),
          (message) => Boolean(message && !message.working && message.status !== 'active'),
          'fixture run did not settle'
        );
      const independent = await create();
      const untouched = await input(independent, 'independent');
      if (live && !ownerPdf) {
        const { approveLive: _approval, ...unapproved } = untouched;
        assert.equal(
          (await send(independent + '/messages', 400, unapproved)).error,
          'GUI_LIVE_APPROVAL_REQUIRED'
        );
        assert.equal(providerRequests, 0);
      }
      await send(independent + '/messages', 202, untouched);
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
      const targetInput = await input(target, 'target');
      // Observe the entire real HTTP submission/worker lifecycle, not just the final INSERT.
      const bridge = t.mock.method(Atomics, 'wait', () => {
        assert.fail('required-report publication/readback used the sync bridge');
      });
      const publication = new EventEmitter();
      const query = pg.Client.prototype.query;
      const finishing = new WeakSet(),
        publishing = new WeakSet();
      const probe = t.mock.method(pg.Client.prototype, 'query', function (sql, ...args) {
        if (typeof sql === 'string' && sql.startsWith('INSERT INTO publication_versions(')) {
          publicationInserts++;
          publishing.add(this);
          const waiting = query.call(this, POSTGRES_SCOPE_LOCK, [key]);
          publication.emit('insert-attempted');
          return waiting.then(() => query.call(this, sql, ...args));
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
        // The lock-observation window measures PostgreSQL after the real insert
        // arrives. A missing insert still fails at this test's overall deadline.
        const insertAttempt = once(publication, 'insert-attempted', { signal: t.signal });
        [submitted] = await Promise.all([
          send(target + '/messages', 202, targetInput),
          insertAttempt
        ]);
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
        assert.equal(finished.output.answer, answer);
        assert.match(
          finished.output.report.text,
          live ? /Synthetic source-backed report/ : /离线演练报告/
        );
        if (ownerPdf) assert.equal(finished.output.sources[0].pdfPage, 1);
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
      server = await launch();
      assert.deepEqual(await history(target), finished);
      if (publicationCommitted) {
        const report = await fetch(server.origin + target + '/messages/target/report.md', {
          signal: AbortSignal.timeout(3000)
        });
        assert.equal(report.status, 200);
        const bytes = Buffer.from(await report.arrayBuffer());
        assert.deepEqual(bytes, Buffer.from(finished.output.report.text));
        assert.equal(
          createHash('sha256').update(bytes).digest('hex'),
          finished.output.report.sha256
        );
      }
      const requestsAtRestart = providerRequests;
      const cold = await workResearchTask({
        projectDir,
        runId: submitted.runId,
        ...(live
          ? {
              apiKey: 'fixture-only',
              ...(ownerPdf ? { ownerAdmission: true } : {}),
              fetchImpl() {
                assert.fail('a completed report must not dispatch');
              }
            }
          : {
              checkpointAccess: 'postgres-async@1',
              gateway: {
                mode: 'fixture',
                next() {
                  assert.fail('a completed report must not dispatch');
                }
              }
            })
      });
      if (live) {
        assert.equal((await send(target + '/messages', 202, targetInput)).runId, submitted.runId);
        assert.equal(providerRequests, requestsAtRestart);
        assert.equal(providerRequests, 6);
      }
      assert.equal(cold.workerStatus, 'settled');
      assert.equal(cold.publication?.revision ?? null, publicationCommitted ? 1 : null);
      assert.deepEqual(cold.run.rootUsage, { model: 3, tool: 2 });
      assert.deepEqual(
        await inspectResearchCapacity({ projectDir, runId: submitted.runId }),
        ledger
      );
      assert.equal(publicationInserts, 1);
      assert.equal(terminalUpdates, 1);
      assert.equal(bridge.mock.callCount(), 0);
      probe.mock.restore();
      bridge.mock.restore();
    }
  );
}

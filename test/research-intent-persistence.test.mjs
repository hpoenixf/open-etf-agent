import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { promisify } from 'node:util';
import { startLocalGui } from '../src/gui-host/server.mts';
import { GO_DEEPSEEK_MODEL, OPENCODE_GO_CURRENT_ENDPOINT } from '../src/providers/chat.mts';
import { inspectResearchProject, inspectResearchTask } from '../src/research-project/project.mts';
import { mockWebNetwork } from './fixtures/web-network.mjs';

const exec = promisify(execFile);
const testPg = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const original = 'https://issuer.example/benchmark';
const answer = 'Synthetic benchmark evidence was read and checked.';
const intentName = 'select_research_intent';
const result = (msg, finish_reason = 'stop') =>
  Response.json({ choices: [{ message: { role: 'assistant', ...msg }, finish_reason }] });
function propose(id, name, args) {
  return result(
    { tool_calls: [{ type: 'function', id, function: { name, arguments: JSON.stringify(args) } }] },
    'tool_calls'
  );
}

for (const [backend, pgUrl] of [
  ['SQLite', undefined],
  ['PostgreSQL', testPg]
]) {
  test(
    backend + ' native project readback retains early choice and mid-run Deep without replay',
    { skip: backend === 'PostgreSQL' && !pgUrl, timeout: 30_000 },
    async (t) => {
      const root = resolve('test-output');
      await mkdir(root, { recursive: true });
      const projectDir = await mkdtemp(join(root, 'catalog-intent-readback-'));
      const persistenceEnv = {
        OPEN_ETF_AGENT_RUNTIME_STORE: process.env.OPEN_ETF_AGENT_RUNTIME_STORE,
        OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL
      };
      const selected = [pgUrl ? 'postgres' : undefined, pgUrl];
      for (const [index, name] of Object.keys(persistenceEnv).entries()) {
        if (selected[index] === undefined) delete process.env[name];
        else process.env[name] = selected[index];
      }
      let gui;
      t.after(async () => {
        try {
          await gui?.close();
        } finally {
          for (const [name, value] of Object.entries(persistenceEnv)) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
          }
          await rm(projectDir, { recursive: true, force: true });
        }
      });
      const network = mockWebNetwork(t, {
        passthroughLoopback: true,
        routes: {
          'https://issuer.example/robots.txt': { body: 'User-agent: *\nAllow: /\n' },
          [original]: {
            body: '<main><h1>Original benchmark notice</h1><p>Local evidence.</p></main>',
            headers: { 'content-type': 'text/html' }
          }
        }
      });
      const sent = [];
      const options = {
        projectDir,
        processRole: 'web',
        env: { ETF_GUI_PROVIDER_KEY: 'test-only', ETF_GUI_AGENT_FINANCIAL_CHART: '1' },
        liveConfig: {
          gateway: {
            provider: 'opencode-go-owner',
            endpoint: OPENCODE_GO_CURRENT_ENDPOINT,
            model: GO_DEEPSEEK_MODEL,
            apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
          },
          limits: { model: 12, tool: 12, maxTools: 12 },
          connectivity: { web: true }
        },
        async fetchImpl(url, { body }) {
          assert.equal(String(url), OPENCODE_GO_CURRENT_ENDPOINT);
          const input = JSON.parse(body);
          const names = input.tools?.map((row) => row.function.name) ?? [];
          const values = input.messages
            .filter((entry) => entry.role === 'tool')
            .map((entry) => JSON.parse(entry.content).value);
          sent.push(names.includes(intentName));
          switch (sent.length) {
            case 1:
              assert.equal(values.length, 0);
              return propose('choose-research', intentName, { intent: 'research' });
            case 2:
              assert.deepEqual(values[0], { kind: 'auto-intent@1', intent: 'research' });
              return propose('read-original', 'public_web_read', { url: original });
            case 3:
              assert.match(values[1].kind, /^public-web-page@/);
              return propose('choose-deep', intentName, { intent: 'deep' });
            case 4:
              assert.equal(values[2].kind, 'auto-midrun-intent@1');
              assert.equal(values[2].modelUsed, 3);
              return result({ content: answer });
            default:
              assert.fail('an already-settled original, intent, or model request replayed');
          }
        }
      };
      gui = await startLocalGui(options);
      const call = async (path, expect, value) => {
        const r = await fetch(gui.origin + path, {
          ...(value === undefined
            ? {}
            : {
                method: 'POST',
                headers: { origin: gui.origin, 'content-type': 'application/json' },
                body: JSON.stringify(value)
              }),
          signal: AbortSignal.timeout(7000)
        });
        const text = await r.text();
        assert.equal(r.status, expect, text);
        return JSON.parse(text);
      };
      const readWorkspace = async () => (await call('/api/workspace', 200)).capabilities;
      assert.equal((await readWorkspace()).includes('daily-watch'), Boolean(pgUrl));
      const route = '/api/conversations/' + (await call('/api/conversations', 201, {})).id;
      const turn = {
        messageId: 'typed-intent-persistence',
        question: '查询并比较这个指数近期的基准变更。',
        skillId: 'auto',
        researchDepth: 'auto'
      };
      const { runId } = await call(route + '/messages', 202, turn);
      let entry;
      for (let i = 0; i < 140; i++) {
        entry = (await call(route, 200)).messages[0];
        if (entry && !entry.working && ['completed', 'failed'].includes(entry.status)) break;
        await delay(35);
      }
      assert.equal(entry?.status, 'completed', JSON.stringify(entry));
      assert.equal(entry.effectiveResearchIntent, 'deep');
      assert.equal(entry.output.answer, answer);
      assert.deepEqual(sent, [true, false, true, false]);
      const { persistence } = await inspectResearchProject({ projectDir });
      assert.equal(persistence, pgUrl ? 'postgres@1' : undefined);

      const read = async () => (await inspectResearchTask({ projectDir, runId })).run;
      const prior = await read();
      const intents = (snapshot) =>
        snapshot.messages
          .filter((entry) => entry.role === 'tool' && entry.callId.startsWith('choose-'))
          .map((entry) => entry.result.value);
      const receipts = intents(prior.snapshot);
      assert.deepEqual(
        receipts.map(({ kind, intent }) => [kind, intent]),
        [
          ['auto-intent@1', 'research'],
          ['auto-midrun-intent@1', 'deep']
        ]
      );
      assert.equal(prior.rootUsage.model, 4);
      // The two semantic choices are not charged as external tool work.
      assert.equal(prior.rootUsage.tool, 1);
      const cliLedger = async () =>
        JSON.parse(
          (
            await exec(
              process.execPath,
              [
                'src/research-cli.mjs',
                'capacity',
                'inspect',
                '--project',
                projectDir,
                '--run',
                runId
              ],
              { timeout: 9000 }
            )
          ).stdout
        ).requests;
      const ledger = await cliLedger();
      assert.deepEqual(
        ledger.map(({ state, modelOrdinal }) => [state, modelOrdinal]),
        [
          ['completed', 1],
          ['completed', 2],
          ['completed', 3],
          ['completed', 4]
        ]
      );

      const webRequests = network.calls.length;
      assert.equal(network.calls.filter(({ url }) => url === original).length, 1);
      await gui.close();
      gui = await startLocalGui(options);
      assert.equal((await readWorkspace()).includes('daily-watch'), Boolean(pgUrl));
      assert.deepEqual((await call(route, 200)).messages[0], entry);
      assert.equal((await call(route + '/messages', 202, turn)).runId, runId);
      const reopened = await read();
      assert.equal(JSON.stringify(intents(reopened.snapshot)), JSON.stringify(receipts));
      assert.deepEqual(reopened.rootUsage, prior.rootUsage);
      assert.deepEqual(await cliLedger(), ledger);
      assert.equal(sent.length, 4);
      assert.equal(network.calls.length, webRequests);
      const files = await readdir(projectDir, { recursive: true });
      assert.ok(!files.includes('gui-daily-watch'), 'the host never created a Daily sidecar');
      const sqliteFiles = files.filter((name) =>
        /\.(?:sqlite3?|db)(?:-(?:wal|shm|journal))?$/i.test(name)
      );
      if (pgUrl) assert.deepEqual(sqliteFiles, []);
      else
        assert.ok(sqliteFiles.length > 0, 'the local Project still uses its Session SQLite store');
    }
  );
}

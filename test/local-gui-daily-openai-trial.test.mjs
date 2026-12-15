import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import { startLocalGui, startLocalScheduledWorker } from '../src/gui-host/server.mts';
import {
  inspectResearchCapacity,
  inspectResearchProject,
  inspectResearchTask,
  readResearchOutput
} from '../src/research-project/project.mts';
import { DAILY_OPENAI_TRIAL_FILE } from '../src/gui-host/daily-openai-permit.mts';
import { acceptanceDiagnostic, observed } from './fixtures/paid-acceptance-diagnostics.mjs';

const postgres = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const endpoint = 'https://api.openai.com/v1/responses';
const model = 'gpt-6.1-terra';
const scope = { provider: true, data: true, cost: true, syntheticOnly: true };
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

for (const outcome of [
  'accepted',
  'http-429',
  'transport-unknown',
  'missing-usage',
  'invalid-usage',
  'wrong-tier',
  'revoked-after-admission'
]) {
  test(
    `isolated PG Daily Watch sends one scoped Responses request and never uses Go or resends (${outcome})`,
    { skip: !postgres && 'requires fresh restricted PostgreSQL', timeout: 35_000 },
    async (t) => {
      const old = {
        OPEN_ETF_AGENT_RUNTIME_STORE: process.env.OPEN_ETF_AGENT_RUNTIME_STORE,
        OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL
      };
      process.env.OPEN_ETF_AGENT_RUNTIME_STORE = 'postgres';
      process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL = postgres;
      t.after(() => {
        for (const [key, value] of Object.entries(old))
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
      });
      await mkdir('test-output', { recursive: true });
      const projectDir = await mkdtemp(resolve('test-output/daily-openai-trial-'));
      const due = Date.UTC(new Date().getUTCFullYear() + 1, 1, 4, 1);
      const approvedAtMs = due - 5 * 60_000;
      const question =
        '【早报】A synthetic planet has two moons. Report that fact without claiming a real discovery.';
      const calls = [];
      const hosts = [];
      let dispatchedAt;
      let now = approvedAtMs;
      t.mock.method(Date, 'now', () => now);
      t.after(async () => {
        for (const host of hosts) await host.close();
        await rm(projectDir, { recursive: true, force: true });
      });
      const options = {
        projectDir,
        liveConfig: {
          gateway: {
            provider: 'opencode-go-owner',
            endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
            model: 'synthetic-go-model',
            apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
          },
          openAIBackup: {
            profile: 'owner-gpt-6-1-terra@1',
            maxOutputTokens: 1024,
            maxAttempts: 16
          },
          limits: { model: 1 }
        },
        env: {
          ETF_GUI_DAILY_AUTORUN: '1',
          ETF_GUI_PROVIDER_KEY: 'go-fixture-placeholder',
          ETF_OPENAI_API_KEY: 'openai-fixture-placeholder'
        },
        async fetchImpl(url, init) {
          dispatchedAt = performance.now();
          calls.push([String(url), init.method]);
          assert.equal(String(url), endpoint);
          assert.equal(init.method, 'POST');
          assert.equal(init.headers.authorization, 'Bearer openai-fixture-placeholder');
          const body = JSON.parse(init.body);
          assert.equal(body.model, model);
          assert.equal(body.service_tier, 'default');
          assert.ok(body.max_output_tokens <= 1024);
          assert.match(init.body, /synthetic planet/);
          if (outcome === 'transport-unknown') throw new TypeError('synthetic lost response');
          if (outcome === 'http-429')
            return Response.json({ error: { message: 'synthetic 429' } }, { status: 429 });
          return Response.json({
            object: 'response',
            model,
            status: 'completed',
            service_tier: outcome === 'wrong-tier' ? 'priority' : 'default',
            output: [
              {
                type: 'message',
                role: 'assistant',
                status: 'completed',
                content: [{ type: 'output_text', text: 'The fixture planet has two moons.' }]
              }
            ],
            ...(outcome === 'missing-usage'
              ? {}
              : {
                  usage: {
                    input_tokens: 30,
                    output_tokens: 10,
                    total_tokens: outcome === 'invalid-usage' ? 41 : 40
                  }
                })
          });
        }
      };
      const web = await startLocalGui({ ...options, processRole: 'web' });
      hosts.push(web);
      const url = web.origin + '/api/daily-watch';
      const create = async (value) => {
        const resp = await fetch(url, {
          method: 'POST',
          headers: { origin: web.origin, 'content-type': 'application/json' },
          body: JSON.stringify({ question: value, enabled: true, localTime: '09:00' })
        });
        assert.equal(resp.status, 201);
        return (await resp.json()).id;
      };
      const unrelated = await create('【早报】Out of scope. Must remain untouched.');
      const watchId = await create(question);
      const { projectId, configSha256 } = await inspectResearchProject({ projectDir });
      const file = join(projectDir, DAILY_OPENAI_TRIAL_FILE);
      const permit = {
        profile: 'isolated-daily-openai-primary@1',
        scope: {
          projectId,
          configSha256,
          watchId,
          revision: 1,
          scheduledAtMs: due,
          questionSha256: sha256(question)
        },
        route: {
          endpoint,
          model,
          serviceTier: 'default',
          maxModelCalls: 1,
          maxInputBytes: 16_384,
          maxOutputTokens: 1024
        },
        approved: scope,
        confirmedAtMs: approvedAtMs,
        expiresAtMs: due + 60_000
      };
      // This first permit is an otherwise valid document for a different owner.
      const save = async (value) => {
        await writeFile(file + '.next', JSON.stringify(value), { mode: 0o600, flag: 'wx' });
        await rename(file + '.next', file);
      };
      await save({ ...permit, scope: { ...permit.scope, projectId: 'separate-owner' } });
      const worker = await startLocalScheduledWorker({
        ...options,
        isolatedDailyOpenAITrial: true
      });
      hosts.push(worker);
      now = due;
      await worker.sweepDaily();
      assert.equal(calls.length, 0);
      const during = await (await fetch(url)).json();
      assert.equal(during.items.filter((x) => x.history.length).length, 0);
      // Use a newly approved scope; no old occurrence was acquired from the rejected permit.
      now = approvedAtMs;
      const approvalStart = performance.now();
      await save(permit);
      const approvalObserved = performance.now();
      now = due;
      const revoked = outcome === 'revoked-after-admission';
      let afterAdmission = 0;
      let revokedAt;
      if (revoked) {
        const query = pg.Client.prototype.query;
        t.mock.method(pg.Client.prototype, 'query', function (statement, values, ...rest) {
          const pending = query.call(this, statement, values, ...rest);
          if (
            typeof statement === 'string' &&
            statement.includes('UPDATE') &&
            statement.includes('SET state=$1,updated_at=$2') &&
            Array.isArray(values) &&
            values[0] === 'dispatched'
          ) {
            return pending.then(async (result) => {
              if (result.rowCount === 1) {
                afterAdmission++;
                revokedAt = performance.now();
                await rm(file);
              }
              return result;
            });
          }
          return pending;
        });
      }
      const sweepStarted = performance.now();
      await worker.sweepDaily();
      const sweepSettled = performance.now();
      assert.equal(afterAdmission, revoked ? 1 : 0);
      const expectedCalls = revoked ? [] : [[endpoint, 'POST']];
      assert.deepEqual(calls, expectedCalls);
      const snapshot = await (await fetch(url)).json();
      const selected = snapshot.items.find((row) => row.id === watchId);
      assert.equal(snapshot.items.find((row) => row.id === unrelated).history.length, 0);
      assert.equal(selected.history.length, 1);
      const occurrence = selected.history[0];
      assert.equal(occurrence.emailStatus, 'off');
      const task = { projectDir, runId: occurrence.runId };
      const { definition, run } = await inspectResearchTask(task);
      assert.equal(
        definition.authorization.dailyOpenAIPrimary.approvalSha256,
        sha256(JSON.stringify(permit))
      );
      const accepted = outcome === 'accepted';
      assert.equal(run.status, accepted ? 'completed' : 'failed');
      const original = accepted ? await readResearchOutput(task) : null;
      if (original) assert.match(JSON.stringify(original), /fixture planet has two moons/);
      const includeDiagnostic = accepted || revoked || outcome === 'transport-unknown';
      const capacity = includeDiagnostic ? await inspectResearchCapacity(task) : null;
      if (capacity) {
        assert.equal(capacity.requests.length, 1);
        assert.equal(capacity.requests[0].state, accepted ? 'completed' : 'unknown');
      }
      await worker.close();
      const restart = performance.now();
      const cold = await startLocalScheduledWorker({ ...options, isolatedDailyOpenAITrial: true });
      hosts.push(cold);
      // Even a still-valid permit cannot replay a previously consumed occurrence.
      await cold.sweepDaily();
      await cold.sweepDigest();
      assert.deepEqual(calls, expectedCalls);
      await rm(file, { force: true });
      await cold.sweepDaily();
      assert.deepEqual(calls, expectedCalls);
      const after = await (await fetch(url)).json();
      assert.deepEqual(after.items, snapshot.items);
      if (original) assert.deepEqual(await readResearchOutput(task), original);
      if (includeDiagnostic) {
        assert.deepEqual(await inspectResearchCapacity(task), capacity);
        const boundary = revoked ? revokedAt : dispatchedAt;
        assert.ok(Number.isFinite(boundary));
        const facts = [
          observed('authorization', 'authorized', approvalStart, approvalObserved),
          observed('reservation', 'held', sweepStarted, boundary),
          observed(
            'physical-dispatch',
            revoked ? 'refused-before-dispatch' : 'attempted',
            sweepStarted,
            revoked ? sweepSettled : boundary
          )
        ];
        if (!revoked)
          facts.push(
            observed(
              'provider-receipt',
              accepted ? 'response-received' : 'outcome-unknown',
              boundary,
              sweepSettled,
              accepted
            )
          );
        facts.push(
          observed('cold-read', accepted ? 'verified' : 'unchanged-after-failure', restart)
        );
        const diagnostic = await acceptanceDiagnostic(
          t,
          projectDir,
          'daily-watch',
          accepted ? 1 : revoked ? 2 : 3,
          facts
        );
        assert.equal(
          diagnostic.find((row) => row.stage === 'physical-dispatch').code,
          revoked ? 'refused-before-dispatch' : 'attempted'
        );
        const receipt = diagnostic.find((row) => row.stage === 'provider-receipt');
        if (revoked) assert.equal(receipt, undefined);
        else
          assert.deepEqual(
            [receipt.code, receipt.usageReceiptComplete],
            accepted ? ['response-received', true] : ['outcome-unknown', false]
          );
        assert.doesNotMatch(
          JSON.stringify(diagnostic),
          /fixture planet|api.openai.com|placeholder|synthetic lost response/
        );
      }
    }
  );
}

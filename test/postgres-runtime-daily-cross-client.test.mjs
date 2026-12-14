import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { get as requestHttp } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { startLocalGui, startLocalScheduledWorker } from '../src/gui-host/server.mts';
import {
  createScheduledReportEmailHook,
  inspectScheduledEmailDelivery
} from '../src/schedule/report-email.mts';

const exec = promisify(execFile);
const url = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const cli = fileURLToPath(new URL('../src/research-cli.mjs', import.meta.url));
const endpoint = 'https://opencode.ai/inference/go/openai/v1/chat/completions';
const watchPath = '/api/daily-watch';
const answer = '已保存的合成日报正文。';
const hash = createHash('sha256').update(answer).digest('hex');
const marketOpen = Date.parse('2027-02-04T09:00:00+08:00');
const dayMs = 86400000;

function discardHttpResponse(url) {
  return new Promise((resolve, reject) => {
    const req = requestHttp(url, { agent: false }, (res) => {
      if (res.statusCode !== 200) return reject(new Error('progress endpoint unavailable'));
      res.destroy();
      resolve();
    });
    req.once('error', reject);
    req.setTimeout(2500, () => req.destroy(new Error('progress disconnect timed out')));
  });
}

test(
  'Workspace cursor reconnect and local Research CLI read and cancel the original Daily Run',
  { skip: !url && 'requires isolated PostgreSQL', timeout: 45000 },
  async (t) => {
    const root = resolve('test-output');
    await mkdir(root, { recursive: true });
    const projectDir = await mkdtemp(join(root, 'daily-cross-client-'));
    const runtimeEnv = {
      OPEN_ETF_AGENT_RUNTIME_STORE: 'postgres',
      OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: url
    };
    const priorRuntimeEnv = Object.fromEntries(
      Object.keys(runtimeEnv).map((key) => [key, process.env[key]])
    );
    Object.assign(process.env, runtimeEnv);
    let web, worker, gate, pending;
    let now = marketOpen - 600000;
    let calls = 0;
    const deliveries = [];
    t.after(async () => {
      gate?.release.resolve();
      await pending?.catch(() => {});
      await worker?.close();
      await web?.close();
      for (const [key, value] of Object.entries(priorRuntimeEnv))
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      await rm(projectDir, { recursive: true, force: true });
    });
    const settings = {
      projectDir,
      dailyClock: () => now,
      liveConfig: {
        gateway: {
          provider: 'opencode-go-owner',
          endpoint,
          model: 'synthetic',
          apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
        },
        limits: { model: 1 }
      },
      env: {
        ETF_GUI_PROVIDER_KEY: 'fixture-placeholder',
        ETF_GUI_DAILY_AUTORUN: '1',
        ETF_GUI_DAILY_WATCH_SKILL: 'daily-watch-brief',
        ETF_GUI_DAILY_WATCH_SKILL_SCOPE: 'labeled'
      }
    };
    const openWeb = () =>
      startLocalGui({
        ...settings,
        processRole: 'web',
        fetchImpl() {
          assert.fail('a Web reader called the model');
        },
        onDailyCompleted() {
          assert.fail('a Web reader dispatched delivery');
        }
      });
    const destination = {
      address: 'owner@example.invalid',
      version: 'daily-synthetic-revision',
      verified: true,
      enabled: true
    };
    const openWorker = (cold = false) =>
      startLocalScheduledWorker({
        ...settings,
        async fetchImpl(uri, request) {
          assert.equal(cold, false, 'cold Worker dispatched an old occurrence');
          assert.equal(String(uri), endpoint);
          assert.match(
            JSON.parse(request.body).messages[0].content,
            /News window \(Asia\/Shanghai\)/
          );
          calls++;
          const current = gate;
          current.entered.resolve();
          await current.release.promise;
          return Response.json({
            choices: [{ message: { role: 'assistant', content: answer }, finish_reason: 'stop' }]
          });
        },
        onDailyCompleted: createScheduledReportEmailHook({
          resolveConfirmedDestination: async () => destination,
          async transport({ text, idempotencyKey }) {
            assert.equal(cold, false, 'cold Worker redispatched a delivery');
            deliveries.push({ text, idempotencyKey });
            throw new Error('Synthetic uncertain acknowledgement; no network was called');
          }
        })
      });
    const get = async (path, status = 200, options = {}) => {
      const res = await fetch(web.origin + path, {
        signal: AbortSignal.timeout(4000),
        headers: { connection: 'close' },
        ...options
      });
      assert.equal(res.status, status, path);
      return res.json();
    };
    const readCli = async (command, runId) => {
      const { stdout } = await exec(
        process.execPath,
        [cli, ...command.split(' '), '--project', projectDir, '--run', runId],
        {
          env: { PATH: process.env.PATH, LANG: 'C', ...runtimeEnv },
          timeout: 8000,
          maxBuffer: 2 * 1024 * 1024
        }
      );
      return JSON.parse(stdout);
    };
    function progressPath({ conversationId, messageId }) {
      return '/api/conversations/' + conversationId + '/messages/' + messageId;
    }
    web = await openWeb();
    const { emailConsentToken } = await get(watchPath);
    assert.ok(emailConsentToken);
    const watch = await get(watchPath, 201, {
      method: 'POST',
      headers: { origin: web.origin, 'content-type': 'application/json' },
      body: JSON.stringify({
        question: '【早报】跨端合成日报',
        localTime: '09:00',
        enabled: true,
        emailEnabled: true,
        emailConsentToken
      })
    });
    worker = await openWorker();
    async function startOccurrence(at, date) {
      gate = { entered: Promise.withResolvers(), release: Promise.withResolvers() };
      now = at;
      pending = worker.sweepDaily();
      await Promise.race([
        gate.entered.promise,
        pending.then(() => assert.fail('Daily sweep finished without starting the fixed request'))
      ]);
      const entry = (await get(watchPath)).items
        .find((item) => item.id === watch.id)
        .history.find((occurrence) => occurrence.date === date);
      assert.equal(entry.status, 'submitted');
      assert.ok(entry.runId);
      return entry;
    }
    const first = await startOccurrence(marketOpen, '2027-02-04');
    const firstPath = progressPath(first);
    const events = firstPath + '/progress/events';
    const initial = await get(events);
    assert.equal(initial.schemaVersion, 'run-progress@1');
    assert.equal(initial.mode, 'snapshot');
    assert.ok(initial.cursor);
    assert.notEqual(initial.snapshot.execution, 'cancelled');
    assert.equal(initial.snapshot.publication.status, 'not-published');
    await discardHttpResponse(web.origin + events + '?after=' + initial.cursor);
    const afterDisconnect = await readCli('run inspect', first.runId);
    assert.equal(afterDisconnect.run.runId, first.runId);
    assert.equal(afterDisconnect.run.status, 'active');
    assert.ok(!afterDisconnect.run.cancelled);
    assert.equal(calls, 1);
    assert.equal(deliveries.length, 0);
    gate.release.resolve();
    await pending;

    const reconnected = await get(events + '?after=' + initial.cursor);
    assert.equal(reconnected.mode, 'delta');
    assert.equal(reconnected.snapshot.execution, 'completed');
    assert.ok(reconnected.events.some((event) => event.code === 'completed'));
    assert.ok(reconnected.events[0].position > initial.events.at(-1).position);
    assert.equal(reconnected.snapshot.publication.status, 'published');
    assert.equal(reconnected.snapshot.publication.sha256, hash);
    const readBody = await get(firstPath + '/body');
    assert.equal(readBody.conversationId, first.conversationId);
    assert.equal(readBody.messageId, first.messageId);
    assert.equal(readBody.body.text, answer);
    const originalReport = await readCli('report inspect', first.runId);
    assert.equal(originalReport.runId, first.runId);
    assert.equal(originalReport.publication.receipt.runId, first.runId);
    assert.equal(originalReport.publication.receipt.rootId, first.runId);
    assert.equal(originalReport.publication.receipt.revision, readBody.body.revision);
    assert.equal(originalReport.publication.content.text, answer);
    assert.equal(originalReport.answer.sha256, readBody.body.sha256);
    assert.equal(originalReport.answer.sha256, hash);
    assert.equal(originalReport.reportStatus, 'not-created'); // Daily publishes the body, not a separate markdown artifact.
    const originalCapacity = await readCli('capacity inspect', first.runId);
    assert.deepEqual(
      originalCapacity.requests.map((r) => [r.modelOrdinal, r.state]),
      [[1, 'completed']]
    );
    assert.equal(deliveries.length, 1);
    assert.equal(deliveries[0].text, answer);
    const receiptRef = {
      directory: join(projectDir, 'scheduled-email'),
      occurrenceId: watch.id + ':' + first.date
    };
    const originalDelivery = await inspectScheduledEmailDelivery(receiptRef);
    assert.equal(originalDelivery.status, 'unknown');
    assert.equal(originalDelivery.attempts, 1);

    // Cancel the next occurrence, never the already published one. The model
    // was already called in this case; cancellation cannot refund its request.
    const second = await startOccurrence(marketOpen + dayMs, '2027-02-05');
    assert.notEqual(second.runId, first.runId);
    const secondPath = progressPath(second);
    const beforeCancel = await get(secondPath + '/progress/events');
    assert.equal(beforeCancel.snapshot.publication.status, 'not-published');
    assert.equal((await readCli('run inspect', second.runId)).run.status, 'active');
    const cancel = await readCli('run cancel', second.runId);
    assert.equal(cancel.run.runId, second.runId);
    assert.ok(cancel.run.cancelled || cancel.run.status === 'cancelled');
    gate.release.resolve();
    await pending;
    const cancelled = await get(secondPath + '/progress/events');
    assert.equal(cancelled.snapshot.execution, 'cancelled');
    assert.equal(cancelled.snapshot.publication.status, 'not-published');
    assert.equal((await get(secondPath + '/body', 409)).error, 'BODY_NOT_PUBLISHED');
    assert.equal((await readCli('run inspect', second.runId)).run.status, 'cancelled');
    const cancelledCapacity = await readCli('capacity inspect', second.runId);
    assert.equal(cancelledCapacity.requests.length, 1);
    assert.equal(calls, 2);
    assert.equal(deliveries.length, 1);

    await worker.close();
    worker = null;
    await web.close();
    web = await openWeb();
    worker = await openWorker(true);
    await worker.sweepDaily();
    assert.deepEqual(await get(firstPath + '/body'), readBody);
    assert.deepEqual(await readCli('report inspect', first.runId), originalReport);
    assert.deepEqual(await readCli('capacity inspect', first.runId), originalCapacity);
    assert.deepEqual(await readCli('capacity inspect', second.runId), cancelledCapacity);
    assert.deepEqual(await inspectScheduledEmailDelivery(receiptRef), originalDelivery);
    assert.deepEqual((await get(events + '?after=' + reconnected.cursor)).events, []);
    const wrongCursor = await get(secondPath + '/progress/events?after=' + reconnected.cursor);
    assert.equal(wrongCursor.mode, 'reset');
    assert.equal(wrongCursor.snapshot.execution, 'cancelled');
    const denied = await get(firstPath + '/progress/events', 403, {
      headers: { origin: 'https://unrelated.invalid' }
    });
    assert.ok(denied.error);
    assert.equal(calls, 2);
    assert.equal(deliveries.length, 1);
  }
);

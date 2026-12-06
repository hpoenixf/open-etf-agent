import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { startLocalGui, startLocalScheduledWorker } from '../src/gui-server.mjs';
import { createScheduledReportEmailHook } from '../src/scheduled-report-email.mjs';

const liveConfig = {
  gateway: {
    provider: 'opencode-go-owner',
    endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
    model: 'offline-test',
    apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
  },
  limits: { model: 1 }
};
const env = { ETF_GUI_PROVIDER_KEY: 'fixture-placeholder', ETF_GUI_DAILY_AUTORUN: '1' };

test('the management HTTP listener can restart across a due slot without consuming it', async (t) => {
  await mkdir('test-output', { recursive: true });
  const projectDir = await mkdtemp(resolve('test-output/scheduled-worker-role-'));
  const hosts = [];
  t.after(async () => {
    await Promise.all(hosts.map((host) => host.close()));
    await rm(projectDir, { recursive: true, force: true });
  });
  let now = Date.parse('2026-11-22T07:55:00+08:00');
  let calls = 0;
  const outbound = [];
  const destination = {
    address: 'watch@example.invalid',
    enabled: true,
    verified: true,
    version: 'fixture-1'
  };
  const onDailyCompleted = createScheduledReportEmailHook({
    resolveConfirmedDestination: async () => destination,
    async transport({ to, text }) {
      outbound.push({ to, text });
      return { status: 'accepted', receiptId: 'fixture-receipt-1' };
    }
  });
  const options = {
    projectDir,
    liveConfig,
    env,
    dailyClock: () => now,
    onDailyCompleted,
    async fetchImpl() {
      calls++;
      return Response.json({
        choices: [
          {
            message: { role: 'assistant', content: 'Saved scheduled answer.' },
            finish_reason: 'stop'
          }
        ]
      });
    }
  };
  const first = await startLocalGui({ ...options, processRole: 'web' });
  hosts.push(first);
  const path = '/api/daily-watch';
  const read = (host) => fetch(host.origin + path).then((r) => r.json());
  const watch = await fetch(first.origin + path, {
    method: 'POST',
    headers: { origin: first.origin, 'content-type': 'application/json' },
    body: JSON.stringify({
      question: 'Track public gold research',
      localTime: '08:00',
      enabled: true,
      emailEnabled: true,
      emailConsentToken: (await read(first)).emailConsentToken
    })
  });
  assert.equal(watch.status, 201);
  const worker = await startLocalScheduledWorker(options);
  hosts.push(worker);
  assert.equal(Object.hasOwn(worker, 'origin'), false);
  assert.equal(Object.hasOwn(worker, 'handle'), false);
  await worker.sweepDaily();
  assert.equal(calls, 0);
  now = Date.parse('2026-11-22T08:00:00+08:00');
  await first.sweepDaily();
  await first.sweepDigest();
  assert.equal(calls, 0);
  await first.close();
  await worker.sweepDaily();
  assert.equal(calls, 1);
  const second = await startLocalGui({ ...options, processRole: 'web' });
  hosts.push(second);
  const history = (await read(second)).items[0].history;
  assert.equal(history.length, 1);
  assert.equal(history[0].status, 'completed');
  assert.equal(history[0].emailStatus, 'accepted');
  assert.deepEqual(outbound, [{ to: destination.address, text: 'Saved scheduled answer.' }]);
  await worker.close();
  const reopened = await startLocalScheduledWorker(options);
  hosts.push(reopened);
  await reopened.sweepDaily();
  assert.equal(calls, 1);
  assert.equal(outbound.length, 1);
});

test('split entry rejects a worker on a Web listener or without scheduling enabled', async (t) => {
  await assert.rejects(
    startLocalGui({ processRole: 'scheduled-worker' }),
    /INVALID_GUI_PROCESS_ROLE/
  );
  await mkdir('test-output', { recursive: true });
  const projectDir = await mkdtemp(resolve('test-output/scheduled-worker-off-'));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  await assert.rejects(
    startLocalScheduledWorker({
      projectDir,
      liveConfig,
      env: { ...env, ETF_GUI_DAILY_AUTORUN: '0' }
    }),
    /SCHEDULED_WORKER_NOT_CONFIGURED/
  );
});

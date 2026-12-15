import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { mockWebNetwork } from './web-network.mjs';
import { startLocalGui, startLocalScheduledWorker } from '../../src/gui-host/server.mts';
import { createScheduledReportEmailHook } from '../../src/schedule/report-email.mts';

const [projectDir, role, scenario, workflow] = process.argv.slice(2);
const cited = workflow === 'cited';
const drain = scenario === 'drain';
const sourceUrl = 'https://example.com/topology-daily';
const sourceHtml = '<main>Confirmed amount: 12 units.</main>';
const network = cited
  ? mockWebNetwork(
      { mock },
      {
        passthroughLoopback: true,
        routes: {
          'https://example.com/robots.txt': { body: 'User-agent: *\nAllow: /\n' },
          [sourceUrl]: {
            body: sourceHtml,
            headers: { 'content-type': 'text/html; charset=utf-8' }
          }
        }
      }
    )
  : undefined;
const hold = scenario === 'hold-unknown';
const release = Promise.withResolvers();
const relay = Promise.withResolvers();
const liveConfig = {
  gateway: {
    provider: 'opencode-go-owner',
    endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
    model: 'offline-test',
    apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
  },
  limits: { model: cited ? 3 : 1 },
  ...(cited ? { connectivity: { web: true } } : {})
};
const env = {
  ETF_GUI_PROVIDER_KEY: 'fixture-placeholder',
  ETF_GUI_DAILY_AUTORUN: '1',
  ...(cited
    ? {
        ETF_GUI_DAILY_WATCH_SKILL: 'daily-watch-brief',
        ETF_GUI_DAILY_WATCH_SKILL_SCOPE: 'labeled'
      }
    : {})
};
const destination = {
  address: 'watch@example.invalid',
  enabled: true,
  verified: true,
  version: 'fixture-1'
};
let now = Date.parse('2026-11-22T07:55:00+08:00');
let calls = 0;
const mail = [];
const onDailyCompleted = createScheduledReportEmailHook({
  resolveConfirmedDestination: async () => destination,
  async transport({ to, text, idempotencyKey }) {
    mail.push({ to, text });
    if (hold) {
      await new Promise((ack) =>
        process.send({ type: 'relay-accepted-without-ack', to, text, idempotencyKey }, ack)
      );
      // The dummy relay accepted the submission, but the Worker never sees the
      // acknowledgement. The parent ends the actual process at this point.
      await new Promise(() => {});
    }
    if (drain) {
      await new Promise((ack) =>
        process.send({ type: 'relay-awaiting-ack', to, text, idempotencyKey }, ack)
      );
      await relay.promise;
    }
    return { status: 'accepted', receiptId: 'fixture-receipt' };
  }
});
const options = {
  projectDir,
  liveConfig,
  env,
  dailyClock: () => now,
  onDailyCompleted,
  ...(drain ? { dailyBriefHarness: 'single-call@1' } : {}),
  async fetchImpl(url, init) {
    if (String(url) !== liveConfig.gateway.endpoint) throw Error('Unexpected provider');
    calls++;
    if (hold && calls === 1) {
      await new Promise((ack) => process.send({ type: 'model-claimed', calls }, ack));
      await release.promise;
    }
    if (cited) {
      const { messages, tools } = JSON.parse(init.body);
      const result = messages.find((message) => message.role === 'tool');
      if (!result) {
        assert.ok(tools.some((tool) => tool.function.name === 'public_web_read'));
        return Response.json({
          choices: [
            {
              message: {
                role: 'assistant',
                tool_calls: [
                  {
                    id: 'source',
                    type: 'function',
                    function: {
                      name: 'public_web_read',
                      arguments: JSON.stringify({ url: sourceUrl })
                    }
                  }
                ]
              },
              finish_reason: 'tool_calls'
            }
          ]
        });
      }
      const { value } = JSON.parse(result.content);
      assert.match(value.text, /12 units/);
      return Response.json({
        choices: [
          {
            message: {
              role: 'assistant',
              content: '12 units. [[WEB:' + value.manifestSha256 + ':1]]'
            },
            finish_reason: 'stop'
          }
        ]
      });
    }
    return Response.json({
      choices: [
        {
          message: { role: 'assistant', content: 'Exact scheduled answer.' },
          finish_reason: 'stop'
        }
      ]
    });
  }
};
let host;
try {
  host =
    role === 'scheduled-worker'
      ? await startLocalScheduledWorker(options)
      : await startLocalGui({ ...options, processRole: role });
} catch (error) {
  await new Promise((resolve) => process.send({ error: error.code ?? error.message }, resolve));
  process.exit(1);
}
process.send({ type: 'ready', origin: host.origin, pid: process.pid });
process.on('message', async ({ id, command, at }) => {
  try {
    if (command === 'sweep') {
      now = at;
      await host.sweepDaily();
    } else if (command === 'release-model' && hold) {
      release.resolve();
    } else if (command === 'release-relay' && drain) {
      relay.resolve();
    } else if (command === 'close') {
      const closing = host.close();
      if (drain) process.send({ type: 'draining' });
      await closing;
    } else throw Error('fixture: unknown command');
    process.send(
      { id, calls, mail, ...(cited ? { sourceRequests: network.calls.length } : {}) },
      () => {
        if (command === 'close') process.disconnect();
      }
    );
  } catch (error) {
    process.send({ id, error: error.message });
  }
});

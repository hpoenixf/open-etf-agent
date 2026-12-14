import { startLocalGui, startLocalScheduledWorker } from '../../src/gui-host/server.mts';
import { createScheduledReportEmailHook } from '../../src/schedule/report-email.mts';

const [projectDir, role, scenario] = process.argv.slice(2);
const hold = scenario === 'hold-unknown';
const release = Promise.withResolvers();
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
    return { status: 'accepted', receiptId: 'fixture-receipt' };
  }
});
const options = {
  projectDir,
  liveConfig,
  env,
  dailyClock: () => now,
  onDailyCompleted,
  async fetchImpl(url) {
    if (String(url) !== liveConfig.gateway.endpoint) throw Error('Unexpected provider');
    calls++;
    if (hold) {
      await new Promise((ack) => process.send({ type: 'model-claimed', calls }, ack));
      await release.promise;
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
    } else if (command === 'close') {
      await host.close();
    } else throw Error('fixture: unknown command');
    process.send({ id, calls, mail }, () => {
      if (command === 'close') process.disconnect();
    });
  } catch (error) {
    process.send({ id, error: error.message });
  }
});

import { startLocalGui, startLocalScheduledWorker } from '../../src/gui-server.mjs';
import { createScheduledReportEmailHook } from '../../src/scheduled-report-email.mjs';

const [projectDir, role] = process.argv.slice(2);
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
  async transport({ to, text }) {
    mail.push({ to, text });
    return { status: 'accepted', receiptId: 'fixture-receipt' };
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

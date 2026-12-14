import pg from 'pg';
import { startLocalScheduledWorker } from '../../src/gui-host/server.mts';
import { inspectResearchTask } from '../../src/research-project/project.mts';
import { POSTGRES_SCOPE_LOCK } from '../../src/postgres/owner-scope.mts';
import { createScheduledReportEmailHook } from '../../src/schedule/report-email.mts';

const [projectDir, mode, key] = process.argv.slice(2);
const endpoint = 'https://opencode.ai/inference/go/openai/v1/chat/completions';
let now = Date.parse('2027-02-04T08:50:00+08:00'),
  provider = 0,
  publications = 0,
  acknowledgements = 0;
const mail = [];
const destination = {
  address: 'owner@example.invalid',
  version: 'daily-synthetic-revision',
  verified: true,
  enabled: true
};
const query = pg.Client.prototype.query;
const publishing = new WeakSet();
pg.Client.prototype.query = function (sql, ...args) {
  if (typeof sql === 'string' && sql.startsWith('INSERT INTO publication_versions(')) {
    publications++;
    if (mode.startsWith('unknown-')) publishing.add(this);
    if (key)
      return query
        .call(this, POSTGRES_SCOPE_LOCK, [key])
        .then(() => query.call(this, sql, ...args));
  }
  if (sql === 'COMMIT' && publishing.delete(this)) {
    acknowledgements++;
    return query
      .call(this, mode === 'unknown-committed' ? 'COMMIT' : 'ROLLBACK', ...args)
      .then(() => {
        throw new Error('Synthetic unknown initial publication COMMIT acknowledgement');
      });
  }
  return query.call(this, sql, ...args);
};
Atomics.wait = () => process.exit(91);
const liveConfig = {
  gateway: {
    provider: 'opencode-go-owner',
    endpoint,
    model: 'offline-test',
    apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
  },
  limits: { model: 1 }
};
const env = {
  ETF_GUI_PROVIDER_KEY: 'fixture-placeholder',
  ETF_GUI_DAILY_AUTORUN: '1',
  ETF_GUI_DAILY_WATCH_SKILL: 'daily-watch-brief',
  ETF_GUI_DAILY_WATCH_SKILL_SCOPE: 'labeled'
};
const host = await startLocalScheduledWorker({
  projectDir,
  liveConfig,
  env,
  dailyClock: () => now,
  async fetchImpl(url, request) {
    if (mode === 'cold' || String(url) !== endpoint) process.exit(92);
    const body = JSON.parse(request.body);
    if (!body.messages[0].content.includes('News window (Asia/Shanghai)')) process.exit(93);
    provider++;
    return Response.json({
      choices: [
        {
          message: { role: 'assistant', content: '这是一篇已保存的合成日报。' },
          finish_reason: 'stop'
        }
      ]
    });
  },
  onDailyCompleted: createScheduledReportEmailHook({
    resolveConfirmedDestination: async () => destination,
    async transport({ text, idempotencyKey }) {
      if (mode === 'cold') process.exit(94);
      mail.push({ text, idempotencyKey });
      throw new Error('Synthetic uncertain acknowledgement; no network was called');
    }
  })
});
process.send({
  type: 'ready',
  role: 'scheduled-worker',
  pid: process.pid,
  noListener: !host.origin && !host.handle
});
process.on('message', async ({ id, command, at, runId }) => {
  try {
    if (command === 'sweep') {
      now = at;
      await host.sweepDaily();
    } else if (command === 'close') await host.close();
    else if (command !== 'inspect') throw new Error('Unsupported fixture operation');
    const value =
      command === 'inspect'
        ? { inspected: await inspectResearchTask({ projectDir, runId }) }
        : { provider, publications, acknowledgements, mail };
    process.send({ id, ...value }, () => {
      if (command === 'close') process.disconnect();
    });
  } catch (error) {
    process.send({ id, error: error.code ?? error.message });
  }
});

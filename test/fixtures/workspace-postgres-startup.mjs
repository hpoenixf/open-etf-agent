import assert from 'node:assert/strict';
import { lstat, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { startLocalGui, startLocalScheduledWorker } from '../../src/gui-host/server.mts';

const mode = process.argv[2];
assert.ok(['missing-daily-schema', 'ready'].includes(mode), 'select disposable schema variant');
const databaseUrl = process.env.OPEN_ETF_TEST_POSTGRES_URL;
assert.ok(databaseUrl, 'requires a provisioned disposable PostgreSQL runtime');
process.env.OPEN_ETF_AGENT_RUNTIME_STORE = 'postgres';
process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL = databaseUrl;
const liveConfig = {
  gateway: {
    provider: 'opencode-go-owner',
    endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
    model: 'offline-test',
    apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
  },
  limits: { model: 1 }
};

test(
  'disposable PostgreSQL Workspace and Worker qualify their schema before startup',
  { timeout: 20000 },
  async (t) => {
    await mkdir('test-output', { recursive: true });
    const root = await mkdtemp(resolve('test-output/pg-workspace-ready-'));
    const projectDir = join(root, 'project');
    const tests = [];
    t.after(async () => {
      try {
        await Promise.all(tests.map((svc) => svc.close()));
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
    let calls = 0;
    const opts = {
      projectDir,
      env: {
        ETF_GUI_PROVIDER_KEY: 'fixture-placeholder',
        ETF_GUI_DAILY_AUTORUN: '1'
      },
      liveConfig,
      async fetchImpl() {
        calls++;
        throw new Error('unexpected provider call');
      }
    };
    const openWeb = () => startLocalGui({ ...opts, processRole: 'web' });
    const openWorker = () => startLocalScheduledWorker(opts);
    if (mode === 'missing-daily-schema') {
      for (const open of [openWeb, openWorker]) {
        await assert.rejects(open, {
          code: 'POSTGRES_REQUIRED_FEATURE_SCHEMA'
        });
        await assert.rejects(lstat(projectDir), { code: 'ENOENT' });
      }
    } else {
      const web = await openWeb();
      tests.push(web);
      const response = await fetch(web.origin + '/api/daily-watch');
      assert.equal(response.status, 200);
      assert.deepEqual((await response.json()).items, []);
      const worker = await openWorker();
      tests.push(worker);
      assert.ok(worker.leadershipLost instanceof Promise);
      await assert.rejects(openWorker, {
        code: 'SCHEDULED_WORKER_ALREADY_RUNNING'
      });
      await worker.close();
      const coldWorker = await openWorker();
      tests.push(coldWorker);
      assert.ok(coldWorker.leadershipLost instanceof Promise);
      const names = await readdir(projectDir, { recursive: true });
      assert.equal(
        names.some((name) =>
          /(?:^|[/\\])(?:gui-daily-watch|[^/\\]+\.sqlite(?:[-.].*)?)$/u.test(name)
        ),
        false
      );
    }
    assert.equal(calls, 0);
  }
);

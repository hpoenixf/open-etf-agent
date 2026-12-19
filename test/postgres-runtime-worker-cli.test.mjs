import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

async function workerFailure(t, settings, expected) {
  await mkdir('test-output', { recursive: true });
  const project = await mkdtemp(resolve('test-output/worker-cli-'));
  t.after(() => rm(project, { recursive: true, force: true }));
  await assert.rejects(
    promisify(execFile)(
      process.execPath,
      ['src/gui-cli.mjs', '--project', project, '--role', 'scheduled-worker'],
      {
        env: {
          PATH: process.env.PATH,
          LANG: 'C',
          OPEN_ETF_AGENT_RUNTIME_STORE: 'postgres',
          ETF_GUI_DAILY_AUTORUN: '0',
          ...settings
        },
        timeout: 15000
      }
    ),
    (error) => {
      assert.equal(error.code, 1);
      assert.equal(error.stdout, '');
      assert.match(error.stderr, expected);
      return true;
    }
  );
}

const database = process.env.OPEN_ETF_TEST_POSTGRES_URL;
test(
  'the actual CLI reports a disabled Worker without announcing readiness',
  { skip: !database },
  (t) =>
    workerFailure(
      t,
      { OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: database },
      /^GUI_START_FAILED: SCHEDULED_WORKER_NOT_CONFIGURED\n$/
    )
);

test('other typed host rejections stay generic even with sensitive input', (t) =>
  workerFailure(
    t,
    {
      OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: 'postgresql://fixture:private-value@127.0.0.1:9/unused',
      ETF_GUI_CONCURRENT_ADMISSION: 'private-setting'
    },
    /^GUI_START_FAILED: Usage: npm run workspace -- --project DIR \[--port N\] \[--live-config FILE\] \[--role combined\|web\|scheduled-worker\]\n$/
  ));

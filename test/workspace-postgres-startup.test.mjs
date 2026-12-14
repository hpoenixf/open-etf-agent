import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { lstat, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../src/gui-cli.mjs', import.meta.url));

async function fixture(t) {
  await mkdir('test-output', { recursive: true });
  const directory = await mkdtemp(resolve('test-output/pg-startup-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return {
    project: join(directory, 'not-created'),
    run: (role, project, settings) =>
      exec(process.execPath, [cli, '--project', project, '--role', role], {
        env: { PATH: process.env.PATH, LANG: 'C', ...settings },
        timeout: 12000
      })
  };
}

test('explicit PostgreSQL Workspace and Worker refuse missing or invalid settings before creating a project', async (t) => {
  const { project, run } = await fixture(t);
  const invalidUrl = 'file:///private-example-must-not-appear';
  const settings = [
    [{ OPEN_ETF_AGENT_RUNTIME_STORE: 'postgres' }, 'PROJECT_POSTGRES_URL_REQUIRED'],
    [
      {
        OPEN_ETF_AGENT_RUNTIME_STORE: 'postgres',
        OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: invalidUrl
      },
      'PROJECT_POSTGRES_URL_INVALID'
    ],
    [{ OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: invalidUrl }, 'PROJECT_PERSISTENCE_CONFIG_INVALID']
  ];
  for (const role of ['web', 'scheduled-worker']) {
    for (const [env, expected] of settings) {
      await assert.rejects(run(role, project, env), (error) => {
        assert.equal(error.code, 1);
        assert.equal(error.stdout, '');
        assert.equal(error.stderr, 'GUI_START_FAILED: ' + expected + '\n');
        return true;
      });
      await assert.rejects(lstat(project), { code: 'ENOENT' });
    }
  }
});

test('a closed PostgreSQL endpoint cannot create a Workspace or start a Worker', async (t) => {
  const { project, run } = await fixture(t);
  // Reserve then close a local ephemeral port. No external address is contacted.
  const probe = createServer();
  await new Promise((ok, fail) => probe.once('error', fail).listen(0, '127.0.0.1', ok));
  const { port } = probe.address();
  await new Promise((ok, fail) => probe.close((e) => (e ? fail(e) : ok())));
  const env = {
    OPEN_ETF_AGENT_RUNTIME_STORE: 'postgres',
    OPEN_ETF_AGENT_RUNTIME_DATABASE_URL:
      'postgresql://fixture:fixture@127.0.0.1:' + port + '/closed'
  };
  for (const role of ['web', 'scheduled-worker']) {
    await assert.rejects(run(role, project, env), (error) => {
      assert.equal(error.code, 1);
      assert.equal(error.stdout, '');
      assert.equal(error.stderr, 'GUI_START_FAILED: POSTGRES_UNAVAILABLE\n');
      return true;
    });
    await assert.rejects(lstat(project), { code: 'ENOENT' });
  }
});

import assert from 'node:assert/strict';
import { execFile, fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';

const exec = promisify(execFile);
const worker = fileURLToPath(
  new URL('./fixtures/action-confirmation-interrupt.mjs', import.meta.url)
);
const cli = fileURLToPath(new URL('../src/research-cli.mjs', import.meta.url));
const due = '2099-11-01T08:00:00Z';
const postgres = process.env.OPEN_ETF_TEST_REMINDERS_POSTGRES_URL;
const env = postgres ? { OPEN_ETF_AGENT_REMINDERS_DATABASE_URL: postgres } : {};

for (const checkpoint of ['before-native-write', 'after-native-commit']) {
  test(
    'fresh CLI reads a SIGKILL at ' + checkpoint,
    { timeout: 30_000, skip: !postgres && 'requires a disposable PostgreSQL reminder schema' },
    async (t) => {
      const store = await realpath(await mkdtemp(join(tmpdir(), 'action-interrupt-')));
      t.after(() => rm(store, { recursive: true, force: true }));
      const run = async (...args) =>
        JSON.parse(
          (
            await exec(process.execPath, ['--no-experimental-sqlite', cli, ...args], {
              timeout: 15_000,
              env
            })
          ).stdout
        );
      const action = (op, ...args) =>
        run(
          'action',
          op,
          '--store',
          store,
          '--conversation',
          'synthetic',
          '--id',
          'sample',
          ...args
        );
      const draft = await action(
        'draft',
        '--',
        'reminder',
        'add',
        '--text',
        'Synthetic interruption',
        '--due',
        due
      );
      const child = fork(worker, [store, draft.id, draft.revision, checkpoint], {
        execArgv: ['--no-experimental-sqlite'],
        env,
        stdio: ['ignore', 'ignore', 'ignore', 'ipc']
      });
      t.after(() => {
        if (child.exitCode == null && child.signalCode == null) child.kill('SIGKILL');
      });
      const exited = once(child, 'exit');
      const reached = await Promise.race([
        once(child, 'message'),
        exited.then(() => {
          throw Error('worker exited before checkpoint');
        })
      ]);
      assert.deepEqual(reached[0], { checkpoint });
      child.kill('SIGKILL');
      assert.deepEqual(await exited, [null, 'SIGKILL']);
      const { items } = await run('reminder', 'list', '--store', store);
      if (checkpoint === 'after-native-commit') {
        assert.equal(items.length, 1);
        await run(
          'reminder',
          'defer',
          '--store',
          store,
          '--id',
          items[0].id,
          '--occurrence',
          '1',
          '--due',
          '2099-12-01T08:00:00Z'
        );
      } else {
        assert.equal(items.length, 0);
      }
      const result = await action('inspect');
      assert.equal(
        result.state,
        checkpoint === 'after-native-commit' ? 'executed' : 'execution-unconfirmed'
      );
      if (result.state === 'executed') assert.deepEqual(result.result, items[0]);
      assert.deepEqual(await action('confirm', '--revision', draft.revision), result);
      const after = await run('reminder', 'list', '--store', store);
      assert.equal(after.items.length, items.length);
    }
  );
}

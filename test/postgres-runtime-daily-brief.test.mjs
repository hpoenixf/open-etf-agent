import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { startLocalGui } from '../src/gui-host/server.mts';
import { POSTGRES_SCOPE_LOCK } from '../src/postgres/owner-scope.mts';
import {
  inspectResearchCapacity,
  inspectResearchTask,
  readResearchPublication
} from '../src/research-project/project.mts';
import { inspectScheduledEmailDelivery } from '../src/schedule/report-email.mts';

const url = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const endpoint = 'https://opencode.ai/inference/go/openai/v1/chat/completions';
const path = '/api/daily-watch';
const source = '这是一篇已保存的合成日报。';
const start = Date.parse('2027-02-04T08:50:00+08:00');
const max = { skip: !url && 'requires disposable PostgreSQL', timeout: 45000 };
const liveConfig = {
  gateway: {
    provider: 'opencode-go-owner',
    endpoint,
    model: 'offline-test',
    apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
  },
  limits: { model: 1 }
};
const workerConfig = {
  OPEN_ETF_AGENT_RUNTIME_STORE: 'postgres',
  OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: url
};

// Load a second implementation only at Runtime's public composition entry.
// The rest of the real Daily Worker, fixture evidence and PostgreSQL are unmodified.
const alternateDailyPolicy =
  'data:text/javascript,' +
  encodeURIComponent(`
    import { registerHooks } from 'node:module';
    let visits = 0;
    globalThis[Symbol.for('daily-policy-proof')] = () => { visits++ };
    registerHooks({
      resolve(specifier, context, next) {
        const result = next(specifier, context);
        if (!context.parentURL?.endsWith('/src/composition/runtime.mts') ||
            !result.url.endsWith('/src/research-project/control-policy.mts')) return result;
        const source = 'export * from ' + JSON.stringify(result.url) + ';' +
          'export function dailyBriefTurn({ searches, remainingTools, slots }) {' +
          "globalThis[Symbol.for('daily-policy-proof')]();" +
          "return [[slots <= 2 || remainingTools <= 0, 'deliver']," +
          "[searches >= 25, 'close-search'], [searches >= 15, 'recommend-close']]" +
          ".find(([matches]) => matches)?.[1] ?? null; }";
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(source) };
      }
    });
    process.once('exit', () => {
      if (!visits) {
        console.error('The alternate Daily policy did not execute');
        process.exitCode = 1;
      }
    });
  `);

async function worker(t, directory, mode, key = '', alternate = false) {
  const child = fork(
    new URL('./fixtures/daily-native-runner-process.mjs', import.meta.url),
    [directory, mode, key],
    {
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      execArgv: alternate ? ['--import', alternateDailyPolicy] : [],
      env: workerConfig
    }
  );
  const pending = new Map();
  const exited = once(child, 'exit');
  child.once('exit', (code, signal) => {
    for (const item of pending.values()) item.reject(Error(`Worker exited (${code ?? signal})`));
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
  });
  const ready = await Promise.race([
    once(child, 'message'),
    exited.then(([code, signal]) => assert.fail(`Worker startup exited (${code ?? signal})`))
  ]);
  assert.equal(ready[0].type, 'ready');
  assert.equal(ready[0].role, 'scheduled-worker');
  assert.equal(ready[0].noListener, true);
  child.on('message', (reply) => {
    const item = pending.get(reply.id);
    if (!item) return;
    pending.delete(reply.id);
    if (reply.error) item.reject(new Error(reply.error));
    else {
      const { id: _id, ...value } = reply;
      item.resolve(value);
    }
  });
  let id = 0;
  const send = (command, params = {}) => {
    const current = ++id;
    const item = Promise.withResolvers();
    pending.set(current, item);
    child.send({ id: current, command, ...params });
    return item.promise;
  };
  return {
    pid: ready[0].pid,
    send,
    async close() {
      await send('close');
      assert.deepEqual(await exited, [0, null]);
    }
  };
}

for (const [mode, alternate] of [
  ['normal', false],
  ['normal', true],
  ['unknown-committed', false],
  ['unknown-rolled-back', false]
]) {
  test(
    `dedicated daily brief Runner is native and preserves delivery identity (${mode}${alternate ? ' with alternate policy' : ''})`,
    max,
    async (t) => {
      const normal = mode === 'normal';
      const root = resolve('test-output');
      await mkdir(root, { recursive: true });
      const projectDir = await mkdtemp(join(root, 'pg-daily-native-'));
      const old = Object.fromEntries(
        Object.keys(workerConfig).map((name) => [name, process.env[name]])
      );
      Object.assign(process.env, workerConfig);
      let web;
      t.after(async () => {
        await web?.close();
        for (const [name, value] of Object.entries(old)) {
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
        await rm(projectDir, { recursive: true, force: true });
      });
      web = await startLocalGui({
        projectDir,
        processRole: 'web',
        liveConfig,
        env: {
          ETF_GUI_PROVIDER_KEY: 'fixture-placeholder',
          ETF_GUI_DAILY_AUTORUN: '1',
          ETF_GUI_DAILY_WATCH_SKILL: 'daily-watch-brief',
          ETF_GUI_DAILY_WATCH_SKILL_SCOPE: 'labeled'
        },
        dailyClock: () => start,
        fetchImpl() {
          assert.fail('the Web process must not dispatch a scheduled report');
        },
        onDailyCompleted() {
          assert.fail('the Web process must not send a scheduled report');
        }
      });
      const get = async () => {
        const response = await fetch(web.origin + path, { signal: AbortSignal.timeout(2000) });
        assert.equal(response.status, 200);
        return await response.json();
      };
      const save = async (watchPath, question, status) => {
        const response = await fetch(web.origin + watchPath, {
          method: 'POST',
          signal: AbortSignal.timeout(2000),
          headers: { origin: web.origin, 'content-type': 'application/json' },
          body: JSON.stringify({
            question,
            localTime: normal ? '09:00' : '20:00',
            enabled: true,
            emailEnabled: true,
            emailConsentToken: (await get()).emailConsentToken
          })
        });
        assert.equal(response.status, status);
        return await response.json();
      };
      const watch = await save(path, normal ? '【早报】合成日报' : '晚报：合成日报', 201);
      const at = Date.parse(`2027-02-04T${normal ? '09:00' : '20:00'}:00+08:00`);
      const history = async () => (await get()).items.find(({ id }) => id === watch.id).history;
      const empty = { provider: 0, publications: 0, acknowledgements: 0, mail: [] };
      const key = '-' + randomBytes(6).readUIntBE(0, 6);
      const first = await worker(t, projectDir, mode, normal ? key : '', alternate);
      assert.deepEqual(await first.send('sweep', { at: start }), empty);
      assert.deepEqual(await history(), []);
      const lock = normal ? new pg.Client({ connectionString: url }) : null;
      let completed;
      try {
        if (lock) {
          await lock.connect();
          await lock.query('BEGIN');
          await lock.query(POSTGRES_SCOPE_LOCK, [key]);
        }
        const sweep = first.send('sweep', { at }).then(
          (value) => ({ value }),
          (error) => ({ error })
        );
        if (lock) {
          const [{ pid }] = (await lock.query('SELECT pg_backend_pid() AS pid')).rows;
          const blocked = async () =>
            (
              await lock.query(
                'SELECT EXISTS(SELECT FROM pg_locks WHERE NOT granted AND $1=ANY(pg_blocking_pids(pid))) AS blocked',
                [pid]
              )
            ).rows[0].blocked;
          const startWait = Date.now();
          while (!(await blocked())) {
            assert.ok(
              Date.now() - startWait < 3500,
              'original Worker publication did not reach the PG lock'
            );
            const early = await Promise.race([sweep, delay(20)]);
            if (early?.error) throw early.error;
            assert.equal(early, undefined, 'Worker settled while PostgreSQL is held');
          }
          const [before] = await history();
          assert.equal(before.status, 'submitted');
          const view = await Promise.race([
            first.send('inspect', { runId: before.runId }),
            delay(1500).then(() =>
              assert.fail('same Worker event loop stopped while PostgreSQL waited')
            )
          ]);
          assert.equal(view.inspected.run.status, 'active');
          assert.ok(await blocked());
          await lock.query('ROLLBACK');
        }
        const outcome = await sweep;
        if (outcome.error) throw outcome.error;
        completed = outcome.value;
      } finally {
        if (lock) await lock.end();
      }
      assert.equal(completed.provider, 1);
      assert.equal(completed.publications, 1);
      assert.equal(completed.acknowledgements, normal ? 0 : 1);
      assert.equal(completed.mail.length, normal ? 1 : 0);
      if (normal) {
        assert.equal(completed.mail[0].text, source);
        assert.match(completed.mail[0].idempotencyKey, /^[a-f0-9]{64}$/);
      }
      const [original] = await history();
      assert.equal(original.status, normal ? 'completed' : 'failed');
      if (normal) assert.equal(original.emailStatus, 'unknown');
      const task = { projectDir, runId: original.runId };
      const { definition, run } = await inspectResearchTask(task);
      assert.equal(definition.dailyBriefBudget, 'daily-brief-budget@1');
      assert.equal(run.definition.config.dailyBriefBudget, 'daily-brief-budget@1');
      assert.equal(run.definition.rootLimits.tool, 60);
      assert.equal(run.snapshot.code, normal ? null : 'POSTGRES_ACK_UNKNOWN');
      const output = await readResearchPublication(task);
      assert.equal(
        output.publication?.content.text ?? null,
        mode === 'unknown-rolled-back' ? null : source
      );
      const ledger = await inspectResearchCapacity(task);
      assert.deepEqual(
        ledger.requests.map(({ modelOrdinal, state }) => [modelOrdinal, state]),
        [[1, 'completed']]
      );
      const email = {
        directory: join(projectDir, 'scheduled-email'),
        occurrenceId: watch.id + ':' + original.date
      };
      const receipt = await inspectScheduledEmailDelivery(email);
      assert.equal(receipt.status, normal ? 'unknown' : 'not-started');
      assert.equal(receipt.attempts, normal ? 1 : 0);
      await first.close();
      const cold = await worker(t, projectDir, 'cold');
      assert.notEqual(cold.pid, first.pid);
      assert.deepEqual(await cold.send('sweep', { at }), empty);
      assert.deepEqual(await history(), [original]);
      assert.deepEqual(await readResearchPublication(task), output);
      assert.deepEqual(await inspectResearchCapacity(task), ledger);
      await save(path + '/' + watch.id, normal ? '【早报】修改设置' : '晚报：修改设置', 200);
      assert.deepEqual(await cold.send('sweep', { at }), empty);
      assert.deepEqual(await inspectScheduledEmailDelivery(email), receipt);
      assert.deepEqual(await history(), [original]);
      await cold.close();
    }
  );
}

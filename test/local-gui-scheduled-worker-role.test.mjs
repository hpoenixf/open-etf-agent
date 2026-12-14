import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { startLocalGui, startLocalScheduledWorker } from '../src/gui-server.mjs';
import {
  createScheduledReportEmailHook,
  inspectScheduledEmailDelivery,
  DAILY_BRIEF_COPY_OUTBOX
} from '../src/scheduled-report-email.mjs';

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

const testPostgresUrl = process.env.OPEN_ETF_TEST_POSTGRES_URL;
for (const postgres of [false, true]) {
  test(
    `optional brief copies use separate original-report receipts (${postgres ? 'PostgreSQL' : 'SQLite'})`,
    { skip: postgres && !testPostgresUrl ? 'requires isolated PostgreSQL' : false, timeout: 45000 },
    async (t) => {
      await mkdir('test-output', { recursive: true });
      const projectDir = await mkdtemp(resolve('test-output/brief-copy-'));
      if (postgres) {
        const old = { ...process.env };
        process.env.OPEN_ETF_AGENT_RUNTIME_STORE = 'postgres';
        process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL = testPostgresUrl;
        t.after(() => {
          for (const key of [
            'OPEN_ETF_AGENT_RUNTIME_STORE',
            'OPEN_ETF_AGENT_RUNTIME_DATABASE_URL'
          ]) {
            if (old[key] === undefined) delete process.env[key];
            else process.env[key] = old[key];
          }
        });
      }
      const date = '2027-02-04';
      const at = (hhmm) => Date.parse(date + 'T' + hhmm + ':00+08:00');
      const confirmedAtMs = at('08:50');
      let now = confirmedAtMs,
        calls = 0,
        worker,
        web;
      const sent = [],
        copies = [];
      const ready = Promise.withResolvers(),
        resume = Promise.withResolvers();
      t.after(async () => {
        resume.resolve();
        await worker?.close();
        await web?.close();
        await rm(projectDir, { recursive: true, force: true });
      });
      const primary = {
        address: 'first@example.invalid',
        enabled: true,
        verified: true,
        version: 'first-v1'
      };
      const destination = { ...primary, address: 'second@example.invalid', version: 'second-v1' };
      const fullReportOrigin = 'https://fixture.example';
      const options = {
        projectDir,
        env,
        liveConfig,
        dailyClock: () => now,
        async fetchImpl() {
          return Response.json({
            choices: [
              {
                message: { role: 'assistant', content: 'Original fixture report ' + ++calls },
                finish_reason: 'stop'
              }
            ]
          });
        },
        onDailyCompleted: createScheduledReportEmailHook({
          fullReportOrigin,
          resolveConfirmedDestination: () => primary,
          transport(payload) {
            sent.push(payload);
            return sent.length === 5
              ? { status: 'unknown' }
              : { status: 'accepted', receiptId: 'original-' + sent.length };
          }
        })
      };
      web = await startLocalGui({ ...options, processRole: 'web' });
      const path = '/api/daily-watch';
      const read = () => fetch(web.origin + path).then((r) => r.json());
      const add = async (question, localTime) => {
        const response = await fetch(web.origin + path, {
          method: 'POST',
          headers: { origin: web.origin, 'content-type': 'application/json' },
          body: JSON.stringify({
            question,
            localTime,
            enabled: true,
            emailEnabled: true,
            emailConsentToken: (await read()).emailConsentToken
          })
        });
        assert.equal(response.status, 201);
        return (await response.json()).id;
      };
      const morning = await add('【早报】Synthetic news', '09:00');
      const custom = await add('Other synthetic research', '09:01');
      const evening = await add('晚报：Synthetic news', '20:00');
      const revoked = await add('【晚报】Withdrawn', '20:01');
      const uncertain = await add('【晚报】Unknown primary', '20:02');
      const receipt = (id, directory = DAILY_BRIEF_COPY_OUTBOX) =>
        inspectScheduledEmailDelivery({
          directory: join(projectDir, directory),
          occurrenceId: id + ':' + date
        });
      worker = await startLocalScheduledWorker(options);
      now = at('09:00');
      await worker.sweepDaily();
      await worker.sweepDailyBriefCopies();
      assert.equal(sent.length, 1);
      assert.equal((await receipt(morning)).status, 'not-started');
      await worker.close();
      let approval = { primary, destination, confirmedAtMs };
      let revokeChecks = 0;
      const dailyBriefCopy = {
        watchIds: [morning, custom, evening, revoked, uncertain],
        fullReportOrigin,
        resolveConfirmedCopy: async ({ watchId, date: day }) => {
          assert.equal(day, date);
          if (watchId === revoked && ++revokeChecks > 1) return null;
          return approval;
        },
        async transport(payload) {
          copies.push(payload);
          if (copies.length === 1) {
            ready.resolve();
            await resume.promise;
            return { status: 'accepted', receiptId: 'copy-1' };
          }
          throw new Error('Uncertain fixture acknowledgment');
        }
      };
      const open = () => startLocalScheduledWorker({ ...options, dailyBriefCopy });
      worker = await open();
      const allowed = approval;
      for (approval of [
        null,
        { ...allowed, confirmedAtMs: now + 1 },
        { ...allowed, destination: { ...destination, address: primary.address.toUpperCase() } },
        { ...allowed, primary: { ...primary, version: 'different' } }
      ]) {
        await worker.sweepDailyBriefCopies();
        assert.equal((await receipt(morning)).status, 'not-started');
      }
      approval = allowed;
      const order = Promise.all([worker.sweepDailyBriefCopies(), worker.sweepDailyBriefCopies()]);
      await Promise.race([ready.promise, order.then(() => assert.fail('copy never started'))]);
      // A slow copy cannot hold the next primary occurrence.
      now = at('09:01');
      await worker.sweepDaily();
      assert.equal(sent.length, 2);
      resume.resolve();
      await order;
      await worker.sweepDailyBriefCopies();
      assert.equal((await receipt(custom)).status, 'not-started');
      assert.deepEqual(await receipt(morning), {
        status: 'accepted',
        attempts: 1,
        receiptId: 'copy-1'
      });
      await worker.close();
      worker = await open();
      for (const time of ['20:00', '20:01', '20:02']) {
        now = at(time);
        await worker.sweepDaily();
        await worker.sweepDailyBriefCopies();
      }
      assert.deepEqual(await receipt(evening), { status: 'unknown', attempts: 1 });
      assert.equal((await receipt(revoked)).status, 'not-dispatched');
      assert.equal((await receipt(uncertain)).status, 'not-started');
      assert.equal((await receipt(uncertain, 'scheduled-email')).status, 'unknown');
      assert.equal((await receipt(evening, 'scheduled-email')).status, 'accepted');
      await worker.close();
      worker = await open();
      await worker.sweepDaily();
      await worker.sweepDailyBriefCopies();
      assert.equal(calls, 5);
      assert.equal(sent.length, 5);
      assert.equal(copies.length, 2);
      for (const [original, copy] of [
        [sent[0], copies[0]],
        [sent[2], copies[1]]
      ]) {
        assert.equal(original.to, primary.address);
        assert.equal(copy.to, destination.address);
        assert.notEqual(original.idempotencyKey, copy.idempotencyKey);
        assert.ok(original.html);
        for (const field of ['subject', 'text', 'html']) assert.equal(original[field], copy[field]);
      }
      const history = (await read()).items;
      assert.equal(history.find((row) => row.id === evening).history[0].emailStatus, 'accepted');
      assert.equal(history.find((row) => row.id === uncertain).history[0].emailStatus, 'unknown');
    }
  );
  test(
    `a dedicated worker completes the due slot during a Web restart (${postgres ? 'PostgreSQL runtime' : 'SQLite'})`,
    { skip: postgres && !testPostgresUrl ? 'requires isolated PostgreSQL' : false, timeout: 90000 },
    async (t) => {
      const { fork } = await import('node:child_process');
      const { once } = await import('node:events');
      await mkdir('test-output', { recursive: true });
      const dir = await mkdtemp(resolve('test-output/scheduled-real-processes-'));
      const children = [];
      t.after(async () => {
        await Promise.all(
          children.map(async (child) => {
            if (child.exitCode !== null || child.signalCode !== null) return;
            const exited = once(child, 'exit');
            child.kill();
            await exited;
          })
        );
        await rm(dir, { recursive: true, force: true });
      });
      const nextMessage = (child) =>
        new Promise((resolveNext, rejectNext) => {
          const exited = (code, signal) => {
            child.off('message', message);
            rejectNext(Error(`Process exited: ${code ?? signal}`));
          };
          const message = (data) => {
            child.off('exit', exited);
            if (data.error) rejectNext(Error(data.error));
            else resolveNext(data);
          };
          child.once('exit', exited);
          child.once('message', message);
        });
      const launch = async (role) => {
        const child = fork(
          new URL('./fixtures/daily-worker-role-process.mjs', import.meta.url),
          [dir, role],
          {
            stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
            execArgv: [],
            env: {
              ...process.env,
              ...(postgres
                ? {
                    OPEN_ETF_AGENT_RUNTIME_STORE: 'postgres',
                    OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: testPostgresUrl
                  }
                : {})
            }
          }
        );
        children.push(child);
        const ready = await nextMessage(child);
        assert.equal(ready.type, 'ready');
        let id = 0;
        return {
          ...ready,
          async send(command, at) {
            const next = nextMessage(child);
            child.send({ id: ++id, command, at });
            return next;
          },
          async close() {
            const exited = once(child, 'exit');
            await this.send('close');
            assert.deepEqual(await exited, [0, null]);
          }
        };
      };
      const path = '/api/daily-watch';
      const read = (web) => fetch(web.origin + path).then((r) => r.json());
      const first = await launch('web');
      const worker = await launch('scheduled-worker');
      assert.notEqual(first.pid, worker.pid);
      assert.equal(worker.origin, undefined);
      if (postgres) {
        await assert.rejects(launch('scheduled-worker'), /SCHEDULED_WORKER_ALREADY_RUNNING/);
        await assert.rejects(launch('combined'), /SCHEDULED_WORKER_ALREADY_RUNNING/);
      }
      const created = await fetch(first.origin + path, {
        method: 'POST',
        headers: { origin: first.origin, 'content-type': 'application/json' },
        body: JSON.stringify({
          question: 'Track public gold news',
          localTime: '08:00',
          enabled: true,
          emailEnabled: true,
          emailConsentToken: (await read(first)).emailConsentToken
        })
      });
      assert.equal(created.status, 201);
      await first.close();
      const due = Date.parse('2026-11-22T08:00:00+08:00');
      assert.equal((await worker.send('sweep', due)).calls, 1);
      const second = await launch('web');
      assert.notEqual(first.pid, second.pid);
      assert.notEqual(worker.pid, second.pid);
      const [{ history }] = (await read(second)).items;
      assert.equal(history.length, 1);
      assert.deepEqual([history[0].status, history[0].emailStatus], ['completed', 'accepted']);
      assert.equal((await second.send('sweep', due)).calls, 0);
      assert.deepEqual((await worker.send('sweep', due)).mail, [
        { to: 'watch@example.invalid', text: 'Exact scheduled answer.' }
      ]);
      await worker.close();
      const cold = await launch('scheduled-worker');
      assert.deepEqual(await cold.send('sweep', due), { id: 1, calls: 0, mail: [] });
      if (postgres) {
        await cold.close();
        const { spawn } = await import('node:child_process');
        const { writeFile } = await import('node:fs/promises');
        const { fileURLToPath } = await import('node:url');
        const { default: pg } = await import('pg');
        const db = new pg.Client({ connectionString: testPostgresUrl });
        await db.connect();
        t.after(() => db.end());
        const activity = async () =>
          (
            await db.query(
              "SELECT pid FROM pg_stat_activity WHERE application_name = 'open-etf-daily-fence'"
            )
          ).rows.map(({ pid }) => pid);
        const config = resolve(dir, 'fixture-live-config.json');
        await writeFile(config, JSON.stringify(liveConfig), { mode: 0o600 });
        for (const dedicated of [true, false]) {
          // The default CLI has no --role flag and must also fail visibly on loss.
          const before = new Set(await activity());
          const cli = spawn(
            process.execPath,
            [
              '--import',
              'data:text/javascript,globalThis.fetch=async()=>{throw Error("NETWORK_NOT_ALLOWED_IN_FIXTURE")}',
              fileURLToPath(new URL('../src/gui-cli.mjs', import.meta.url)),
              '--project',
              dir,
              '--live-config',
              config,
              ...(dedicated ? ['--role', 'scheduled-worker'] : [])
            ],
            {
              env: {
                ...env,
                OPEN_ETF_AGENT_RUNTIME_STORE: 'postgres',
                OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: testPostgresUrl
              }
            }
          );
          children.push(cli);
          const exited = once(cli, 'exit');
          let stderr = '';
          cli.stderr.setEncoding('utf8').on('data', (chunk) => {
            stderr += chunk;
          });
          const ready = await Promise.race([
            once(cli.stdout, 'data').then(([chunk]) => JSON.parse(String(chunk))),
            exited.then(([code]) => {
              throw Error(`Worker exited before startup: ${code} ${stderr}`);
            })
          ]);
          assert.equal(ready.role, dedicated ? 'scheduled-worker' : undefined);
          assert.equal(typeof ready.origin, dedicated ? 'undefined' : 'string');
          const newPids = (await activity()).filter((pid) => !before.has(pid));
          assert.equal(newPids.length, 1);
          assert.equal(
            (await db.query('SELECT pg_terminate_backend($1) AS terminated', [newPids[0]])).rows[0]
              .terminated,
            true
          );
          const timeoutSignal = AbortSignal.timeout(5000);
          const lost = await Promise.race([
            exited,
            once(timeoutSignal, 'abort').then(() => {
              assert.fail(
                `${dedicated ? 'dedicated Worker' : 'default combined CLI'} stayed alive after PostgreSQL released its fence`
              );
            })
          ]);
          assert.deepEqual(lost, [1, null]);
          assert.match(stderr, /SCHEDULED_WORKER_LEADERSHIP_LOST/);
          assert.deepEqual((await read(second)).items[0].history, history);
        }

        const restarted = await launch('scheduled-worker');
        assert.deepEqual(await restarted.send('sweep', due), { id: 1, calls: 0, mail: [] });
        const tomorrow = due + 24 * 60 * 60 * 1000;
        assert.equal((await restarted.send('sweep', tomorrow)).calls, 1);
        const next = await restarted.send('sweep', tomorrow);
        assert.equal(next.calls, 1);
        assert.equal(next.mail.length, 1);
      }
    }
  );
}

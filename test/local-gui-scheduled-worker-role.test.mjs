import assert from 'node:assert/strict';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { dailyHttpPostgres, dailyHttpWorkspace } from './fixtures/daily-http-workspace.mjs';
import { startLocalGui, startLocalScheduledWorker } from '../src/gui-host/server.mts';
import {
  createScheduledReportEmailHook,
  deliverScheduledReportEmail,
  inspectScheduledEmailDelivery,
  readCompletedConversationEmailReport,
  DAILY_BRIEF_COPY_OUTBOX
} from '../src/schedule/report-email.mts';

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

test('ordinary programmatic Research still works without PostgreSQL, but has no Daily routes or dispatch', async (t) => {
  const workspace = await dailyHttpWorkspace(t, {
    liveConfig,
    env,
    prefix: 'programmatic-research-no-daily'
  });
  let models = 0,
    mail = 0;
  const answer = 'Original ordinary answer.';
  const options = {
    dailyClock: () => Date.parse('2026-11-22T08:00:00+08:00'),
    async fetchImpl() {
      models++;
      return Response.json({
        choices: [{ message: { role: 'assistant', content: answer }, finish_reason: 'stop' }]
      });
    },
    async onDailyCompleted() {
      mail++;
      return { status: 'accepted' };
    }
  };
  const first = await workspace.launch(options);
  const view = await first.get('/api/workspace').then((r) => r.json());
  assert.equal(view.mode, 'live-research');
  assert.ok(view.capabilities.includes('deep-research'));
  assert.ok(view.capabilities.includes('research-intent'));
  assert.ok(!view.capabilities.includes('daily-watch'));
  assert.equal((await first.get('/api/daily-watch')).status, 404);
  assert.equal(
    (
      await first.post('/api/daily-watch', {
        question: 'Do not schedule',
        localTime: '08:00',
        enabled: true
      })
    ).status,
    404
  );
  assert.equal(
    (await first.post('/api/daily-digest', { localTime: '08:00', enabled: true })).status,
    404
  );
  await first.sweepDaily();
  await first.sweepDigest();
  assert.deepEqual([models, mail], [0, 0]);
  await assert.rejects(
    startLocalScheduledWorker({ ...options, liveConfig, env, projectDir: workspace.projectDir }),
    /SCHEDULED_WORKER_NOT_CONFIGURED/
  );
  const { id } = await first.post('/api/conversations', {}).then((r) => r.json());
  const conversation = '/api/conversations/' + id;
  const bodyPath = conversation + '/messages/manual/body';
  assert.equal(
    (
      await first.post(conversation + '/messages', {
        question: 'Ordinary synthetic research',
        messageId: 'manual'
      })
    ).status,
    202
  );
  async function readTurn(host) {
    const response = await host.get(conversation);
    assert.equal(response.status, 200);
    return (await response.json()).messages.find((message) => message.id === 'manual');
  }
  let settled;
  for (let tries = 0; tries < 100; tries++) {
    const turn = await readTurn(first);
    // The body can already be published while the Run is active or its worker slot is held.
    if (turn?.status === 'completed' && turn.working === false) {
      settled = turn;
      break;
    }
    await new Promise((next) => setTimeout(next, 20));
  }
  assert.ok(settled?.runId, 'Expected the same Run to complete and release its worker slot');
  const warm = await first.get(bodyPath);
  assert.equal(warm.status, 200);
  const body = await warm.json();
  assert.equal(body.status, 'completed');
  assert.equal(body.body.text, answer);
  await first.close();
  const cold = await workspace.launch(options);
  await cold.sweepDaily();
  const readback = await cold.get(bodyPath);
  assert.equal(readback.status, 200);
  assert.deepEqual(await readback.json(), body);
  const reopened = await readTurn(cold);
  assert.equal(reopened?.runId, settled.runId);
  assert.equal(reopened.status, 'completed');
  assert.equal(reopened.working, false);
  assert.deepEqual([models, mail], [1, 0]);
  await assert.rejects(lstat(join(workspace.projectDir, 'gui-daily-watch')), { code: 'ENOENT' });
});

test(
  'the management HTTP listener can restart across a due slot without consuming it',
  dailyHttpPostgres,
  async (t) => {
    const hosts = [];
    t.after(() => Promise.all(hosts.map((host) => host.close())));
    const workspace = await dailyHttpWorkspace(t, {
      liveConfig,
      env,
      postgres: true,
      prefix: 'scheduled-worker-role'
    });
    const { projectDir } = workspace;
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
    const first = await workspace.launch({ ...options, processRole: 'web' });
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
    const second = await workspace.launch({ ...options, processRole: 'web' });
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
  }
);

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
test(
  'optional brief copies use separate original-report receipts (PostgreSQL)',
  dailyHttpPostgres,
  async (t) => {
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
    });
    const workspace = await dailyHttpWorkspace(t, {
      liveConfig,
      env,
      postgres: true,
      prefix: 'brief-copy'
    });
    const { projectDir } = workspace;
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
    web = await workspace.launch({ ...options, processRole: 'web' });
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
  'a dedicated worker completes the due slot during a Web restart (PostgreSQL runtime)',
  { ...dailyHttpPostgres, timeout: 90000 },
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
            OPEN_ETF_AGENT_RUNTIME_STORE: 'postgres',
            OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: testPostgresUrl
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
    await assert.rejects(launch('scheduled-worker'), /SCHEDULED_WORKER_ALREADY_RUNNING/);
    await assert.rejects(launch('combined'), /SCHEDULED_WORKER_ALREADY_RUNNING/);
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
);

test(
  'one-to-two-to-one Daily Workers preserve cited originals across crash, drain and rollback',
  dailyHttpPostgres,
  async (t) => {
    const { fork } = await import('node:child_process');
    const { once } = await import('node:events');
    const { createHash } = await import('node:crypto');
    const { inspectResearchTask, readResearchPublication, inspectResearchCapacity } =
      await import('../src/research-project/project.mts');
    const { loadProjectSources } = await import('../src/research-project/sources.mts');
    const children = [];
    t.after(async () => {
      await Promise.all(
        children.map(({ child, exited }) => {
          if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
          return exited;
        })
      );
    });
    const { projectDir } = await dailyHttpWorkspace(t, {
      liveConfig,
      env,
      postgres: true,
      prefix: 'scheduled-worker-topology'
    });
    // Every child gets the same isolated PG workspace and no inherited provider
    // network. IPC events are assertions at durable boundaries, not sleeps.
    async function launch(role, scenario = 'normal') {
      const child = fork(
        new URL('./fixtures/daily-worker-role-process.mjs', import.meta.url),
        [projectDir, role, scenario, 'cited'],
        {
          stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
          execArgv: [
            '--no-experimental-sqlite',
            '--import',
            'data:text/javascript,globalThis.fetch=async()=>{throw Error("NETWORK_NOT_ALLOWED_IN_FIXTURE")}'
          ],
          env: {
            PATH: process.env.PATH,
            HOME: projectDir,
            TMPDIR: process.env.TMPDIR,
            LANG: 'C',
            OPEN_ETF_AGENT_RUNTIME_STORE: 'postgres',
            OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: testPostgresUrl
          }
        }
      );
      const exited = once(child, 'exit');
      children.push({ child, exited });
      const wait = (match) =>
        (async () => {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 15000);
          const earlyExit = () => controller.abort();
          child.once('exit', earlyExit);
          try {
            for (;;) {
              const [message] = await once(child, 'message', { signal: controller.signal });
              if (match(message)) return message;
            }
          } finally {
            clearTimeout(timeout);
            child.off('exit', earlyExit);
          }
        })();
      const startup = await wait((message) => message.type === 'ready' || message.error);
      let id = 0;
      return {
        ...startup,
        child,
        exited,
        wait,
        async send(command, at) {
          const request = ++id;
          const result = wait((message) => message.id === request);
          child.send({ id: request, command, at });
          const response = await result;
          assert.equal(response.error, undefined);
          return response;
        },
        async close() {
          await this.send('close');
          assert.deepEqual(await exited, [0, null]);
        }
      };
    }
    const watchPath = '/api/daily-watch';
    async function read(web, path = watchPath, body) {
      const response = await fetch(web.origin + path, {
        ...(body
          ? {
              method: 'POST',
              headers: { origin: web.origin, 'content-type': 'application/json' },
              body: JSON.stringify(body)
            }
          : {}),
        signal: AbortSignal.timeout(5000)
      });
      assert.equal(response.status, body ? 201 : 200, path);
      return response.json();
    }
    const bodyPath = (row) =>
      '/api/conversations/' + row.conversationId + '/messages/' + row.messageId + '/body';
    const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
    const due = Date.parse('2026-11-22T08:00:00+08:00');
    const today = '2026-11-22';
    const url = 'https://example.com/topology-daily';
    const expectedMailText = '12 units. [原文](<' + url + '>)';
    const tomorrow = '2026-11-23';
    const afterRollback = '2026-11-24';
    const primaryWeb = await launch('web');
    assert.equal(primaryWeb.type, 'ready');
    const watch = await read(primaryWeb, watchPath, {
      question: '早报：核查公告 ' + url,
      localTime: '08:00',
      enabled: true,
      emailEnabled: true,
      emailConsentToken: (await read(primaryWeb)).emailConsentToken
    });
    const original = await launch('scheduled-worker', 'hold-unknown');
    assert.equal(original.type, 'ready');
    const claimed = original.wait((message) => message.type === 'model-claimed');
    const sweeping = original.send('sweep', due).catch((error) => error);
    assert.equal((await claimed).calls, 1);
    const [{ history: inFlight }] = (await read(primaryWeb)).items;
    assert.equal(inFlight.length, 1);
    const [submitted] = inFlight;
    assert.equal(submitted.status, 'submitted');
    assert.equal(submitted.date, today);
    assert.ok(submitted.runId);
    assert.notEqual(original.pid, primaryWeb.pid);

    const competitor = await launch('scheduled-worker');
    assert.notEqual(competitor.child.pid, original.pid);
    assert.equal(competitor.error, 'SCHEDULED_WORKER_ALREADY_RUNNING');
    assert.deepEqual(await competitor.exited, [1, null]);
    assert.deepEqual((await read(primaryWeb)).items[0].history, inFlight);

    const delivered = original.wait((message) => message.type === 'relay-accepted-without-ack');
    await original.send('release-model');
    const attempt = await delivered;
    assert.equal(attempt.to, 'watch@example.invalid');
    assert.match(attempt.idempotencyKey, /^[a-f0-9]{64}$/);
    const [published] = (await read(primaryWeb)).items[0].history;
    assert.equal(published.runId, submitted.runId);
    assert.equal(published.status, 'completed');
    const report = await read(primaryWeb, bodyPath(published));
    assert.equal(attempt.text, expectedMailText);
    async function snapshot(row, expectedHarness) {
      const task = { projectDir, runId: row.runId };
      const { definition, run } = await inspectResearchTask(task);
      assert.equal(definition.harness, expectedHarness);
      assert.deepEqual(run.rootUsage, { model: 2, tool: 1 });
      const publication = await readResearchPublication(task);
      assert.equal(publication.publication.receipt.runId, row.runId);
      assert.equal(publication.publication.receipt.revision, 1);
      const [, manifestSha256] = publication.publication.content.text.match(
        /\[\[WEB:([a-f0-9]{64}):1\]\]/
      );
      const { catalog } = await loadProjectSources({ projectDir, manifestSha256 });
      const [source] = catalog.documents;
      assert.equal(source.web.finalUrl, url);
      assert.ok(source.web.retrievedAt);
      assert.equal(
        Buffer.from(source.originalBase64, 'base64').toString(),
        '<main>Confirmed amount: 12 units.</main>'
      );
      return { publication, source, capacity: await inspectResearchCapacity(task) };
    }
    const originalEvidence = await snapshot(published, undefined);
    const canonical = originalEvidence.publication.publication.content.text;
    assert.match(canonical, /^12 units\. \[\[WEB:[a-f0-9]{64}:1\]\]$/);
    assert.equal(report.body.text, canonical);
    assert.equal(report.body.sha256, digest(canonical));
    assert.notEqual(digest(attempt.text), digest(canonical));
    const receipt = (day) =>
      inspectScheduledEmailDelivery({
        directory: join(projectDir, 'scheduled-email'),
        occurrenceId: watch.id + ':' + day
      });
    assert.deepEqual(await receipt(today), { status: 'unknown', attempts: 1 });
    const outbox = join(projectDir, 'scheduled-email');
    const [firstReceipt, ...extraReceipts] = await readdir(outbox);
    assert.deepEqual(extraReceipts, []);
    assert.match(firstReceipt, /^[a-f0-9]{64}$/);
    const outboxFor = (name) => readFile(join(outbox, firstReceipt, name));
    const originalIntent = await outboxFor('intent.json');
    const originalAttempt = await outboxFor('attempt-1.json');
    assert.equal(JSON.parse(originalAttempt).idempotencyKey, attempt.idempotencyKey);

    original.child.kill('SIGKILL');
    assert.deepEqual(await original.exited, [null, 'SIGKILL']);
    assert.equal((await sweeping).name, 'AbortError');
    await primaryWeb.close();
    const survivor = await launch('scheduled-worker', 'drain');
    assert.equal(survivor.error, undefined);
    assert.equal(survivor.type, 'ready');
    assert.notEqual(survivor.pid, original.pid);
    for (const at of [due, due + 60000]) {
      const { calls, mail, sourceRequests } = await survivor.send('sweep', at);
      assert.deepEqual({ calls, mail, sourceRequests }, { calls: 0, mail: [], sourceRequests: 0 });
    }
    const coldWeb = await launch('web');
    assert.equal(coldWeb.type, 'ready');
    assert.notEqual(coldWeb.pid, primaryWeb.pid);
    const [cold] = (await read(coldWeb)).items[0].history;
    assert.deepEqual(cold, { ...published, emailStatus: 'unknown' });
    assert.deepEqual(await read(coldWeb, bodyPath(cold)), report);
    assert.deepEqual(await receipt(today), { status: 'unknown', attempts: 1 });

    assert.deepEqual(await snapshot(cold, undefined), originalEvidence);

    // B owns only newly admitted work. Release its fence only after the admitted
    // delivery is settled, even while A (the rollback candidate) is starting.
    const nextDue = due + 86400000;
    const awaitingAck = survivor.wait((message) => message.type === 'relay-awaiting-ack');
    const nextSweep = survivor.send('sweep', nextDue).catch((error) => error);
    const nextAttempt = await awaitingAck;
    assert.notEqual(nextAttempt.idempotencyKey, attempt.idempotencyKey);
    const next = (await read(coldWeb)).items[0].history.find((row) => row.date === tomorrow);
    assert.notEqual(next.runId, cold.runId);
    const nextEvidence = await snapshot(next, 'single-call@1');
    const nextBody = await read(coldWeb, bodyPath(next));
    assert.equal(nextBody.body.text, nextEvidence.publication.publication.content.text);
    assert.equal(nextBody.body.sha256, digest(nextBody.body.text));
    assert.equal(nextAttempt.text, expectedMailText);
    const draining = survivor.wait((message) => message.type === 'draining');
    const closing = survivor.close().catch((error) => error);
    await draining;
    const prematureRollback = await launch('scheduled-worker');
    assert.equal(prematureRollback.error, 'SCHEDULED_WORKER_ALREADY_RUNNING');
    assert.deepEqual(await prematureRollback.exited, [1, null]);
    await survivor.send('release-relay');
    const settled = await nextSweep;
    if (settled instanceof Error) throw settled;
    const { calls, mail, sourceRequests } = settled;
    assert.deepEqual([calls, sourceRequests, mail.length], [2, 2, 1]);
    const closed = await closing;
    if (closed instanceof Error) throw closed;

    const rollback = await launch('scheduled-worker');
    assert.equal(rollback.type, 'ready');
    for (const at of [nextDue, nextDue + 60000]) {
      const { calls, mail, sourceRequests } = await rollback.send('sweep', at);
      assert.deepEqual({ calls, mail, sourceRequests }, { calls: 0, mail: [], sourceRequests: 0 });
    }
    const nextDay = await rollback.send('sweep', nextDue + 86400000);
    assert.deepEqual([nextDay.calls, nextDay.sourceRequests, nextDay.mail.length], [2, 2, 1]);
    const history = (await read(coldWeb)).items[0].history;
    assert.equal(history.length, 3);
    assert.deepEqual(
      history.find((row) => row.date === today),
      cold
    );
    assert.deepEqual(await snapshot(cold, undefined), originalEvidence);
    assert.deepEqual(await snapshot(next, 'single-call@1'), nextEvidence);
    assert.equal(await receipt(today).then((record) => record.attempts), 1);
    assert.deepEqual(await receipt(tomorrow), {
      status: 'accepted',
      attempts: 1,
      receiptId: 'fixture-receipt'
    });
    const fresh = history.find((row) => row.date === afterRollback);
    assert.notEqual(fresh.runId, next.runId);
    assert.notEqual(fresh.runId, cold.runId);
    const freshEvidence = await snapshot(fresh, undefined);
    const freshBody = await read(coldWeb, bodyPath(fresh));
    assert.equal(freshBody.body.text, freshEvidence.publication.publication.content.text);
    assert.equal(freshBody.body.sha256, digest(freshBody.body.text));
    assert.equal(nextDay.mail[0].text, expectedMailText);
    assert.deepEqual(await read(coldWeb, bodyPath(next)), nextBody);
    assert.deepEqual(await outboxFor('intent.json'), originalIntent);
    assert.deepEqual(await outboxFor('attempt-1.json'), originalAttempt);
    await assert.rejects(outboxFor('attempt-2.json'), { code: 'ENOENT' });
    await rollback.close();

    // Seed pre-format receipts through the original, unrendered email contract.
    // New code must read matching terminal receipts without a retry, changed
    // bytes, or reclassifying an unresolved dispatch as not sent.
    const originalRef = {
      conversationId: cold.conversationId,
      messageId: cold.messageId,
      runId: cold.runId,
      revisionId: 'publication:' + digest(canonical),
      sha256: digest(canonical)
    };
    const recipient = {
      address: 'watch@example.invalid',
      enabled: true,
      verified: true,
      version: 'fixture-1'
    };
    let unexpectedSends = 0;
    const noReplay = () => {
      unexpectedSends++;
      return { status: 'not-dispatched' };
    };
    const upgradedHook = createScheduledReportEmailHook({
      resolveConfirmedDestination: () => recipient,
      transport: noReplay
    });
    const changedRecipientHook = createScheduledReportEmailHook({
      resolveConfirmedDestination: () => ({ ...recipient, version: 'fixture-2' }),
      transport: noReplay
    });
    const projected = await readCompletedConversationEmailReport({ ...originalRef, projectDir });
    assert.equal(projected.text, expectedMailText);
    assert.equal(projected.sha256, digest(expectedMailText));
    assert.deepEqual(projected.originalReportRef, originalRef);
    for (const status of ['accepted', 'unknown', 'not-dispatched']) {
      const watchId = 'pre-format-' + status;
      const occurrence = { directory: outbox, occurrenceId: watchId + ':' + today };
      const legacy = await deliverScheduledReportEmail({
        ...occurrence,
        reportRef: originalRef,
        destination: recipient,
        readCompletedReport: () => ({ ...originalRef, status: 'completed', text: canonical }),
        transport(mail) {
          assert.equal(mail.text, canonical);
          return { status, ...(status === 'accepted' ? { receiptId: 'fixture-original' } : {}) };
        }
      });
      assert.equal(legacy.status, status);
      assert.equal(legacy.attempts, 1);
      const job = {
        ...originalRef,
        projectDir,
        watchId,
        date: today,
        scheduledAt: new Date(due).toISOString()
      };
      assert.deepEqual(await upgradedHook(job), legacy);
      await assert.rejects(changedRecipientHook(job), { code: 'EMAIL_OCCURRENCE_BINDING_CHANGED' });
      if (status === 'not-dispatched') {
        assert.equal(legacy.canRetry, true);
        await assert.rejects(
          deliverScheduledReportEmail({
            ...occurrence,
            reportRef: projected,
            originalReportRef: projected.originalReportRef,
            destination: recipient,
            retryNotDispatched: true,
            readCompletedReport: () => projected,
            transport: noReplay
          }),
          { code: 'EMAIL_OCCURRENCE_BINDING_CHANGED' }
        );
      }
      assert.deepEqual(await inspectScheduledEmailDelivery(occurrence), legacy);
    }
    assert.equal(unexpectedSends, 0);
    await coldWeb.close();
  }
);

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { startLocalScheduledWorker } from '../src/gui-host/server.mts';
import { dailyTransaction } from '../src/gui-host/daily-postgres.mts';
import { dailySlot } from '../src/gui-host/daily-watch.mts';
import {
  bindScheduledDailyOpenAI,
  originateScheduledDailyOpenAI,
  watchProviderRevision
} from '../src/gui-host/daily-openai-schedule.mts';
import {
  inspectResearchCapacity,
  inspectResearchProject,
  inspectResearchTask,
  readResearchOutput,
  updateResearchProject
} from '../src/research-project/project.mts';
import { dailyHttpCase, dailyHttpWorkspace } from './fixtures/daily-http-workspace.mjs';

const first = Date.parse('2027-02-04T09:00:00+08:00');
const day = 24 * 60 * 60_000;
const model = 'gpt-6.1-terra';
const go = 'https://opencode.ai/inference/go/openai/v1/chat/completions';
const responses = 'https://api.openai.com/v1/responses';
const sha = (text) => createHash('sha256').update(text).digest('hex');
const approval = {
  route: 'openai-responses@1',
  model,
  approvedData: 'watch-request-no-owner-sources@1',
  approvedCost: 'one-bounded-model-call@1',
  maxInputBytes: 24_576,
  maxOutputTokens: 512,
  startsAtMs: first - 60_000,
  expiresAtMs: first + day + 10 * 60_000
};

test('a scheduled grant needs the exact owner, Watch definition, future time and bounded call', () => {
  const authority = { projectId: 'synthetic-project', configSha256: sha('owner-fixture-settings') };
  const row = {
    id: 'w' + '1'.repeat(24),
    question: '【早报】Synthetic data only.',
    enabled: 1,
    local_time: '09:00',
    config_version: authority.configSha256,
    question_revision: 1,
    provider_revision: 1,
    after_ms: first - 600_000,
    email_enabled: 0,
    digest_version: null
  };
  const revision = watchProviderRevision(row);
  const now = first - 5 * 60_000;
  const issue = (grant, at = now) =>
    originateScheduledDailyOpenAI(authority, row, revision, grant, at, 1024);
  const grant = issue(approval);
  assert.equal(typeof grant, 'string');
  const bind = (overrides = {}, candidate = row, slot = first, clock = slot) =>
    bindScheduledDailyOpenAI({ ...authority, ...overrides }, candidate, grant, slot, clock);
  assert.equal(bind().maxModelCalls, 1);
  assert.notEqual(bind().approvalSha256, bind({}, row, first + day).approvalSha256);
  for (const denied of [
    bind({ projectId: 'other-owner' }),
    bind({ configSha256: sha('other-settings') }),
    bind({}, { ...row, id: 'w' + '2'.repeat(24) }),
    bind({}, { ...row, local_time: '09:30' }),
    bind({}, { ...row, question_revision: 2 }),
    bind({}, { ...row, provider_revision: 2 }),
    bind({}, { ...row, after_ms: row.after_ms + 1 }),
    bind({}, { ...row, email_enabled: 1 }),
    bind({}, row, first - day),
    bind({}, row, first + 2 * day),
    bind({}, row, first, first + 30 * 60_000),
    issue({ ...approval, approvedCost: undefined }),
    issue({ ...approval, route: 'another-provider' }),
    issue({ ...approval, maxInputBytes: 32_769 }),
    issue({ ...approval, maxOutputTokens: 1025 }),
    issue(approval, first)
  ])
    assert.equal(denied, null);
});

dailyHttpCase(
  'opted Daily Watch uses the approved provider with complete receipts; unknown or incomplete outcomes never retry',
  async (t, postgres) => {
    let now = first - 5 * 60_000;
    const calls = [];
    const workers = [];
    // A scheduled grant covers only the Watch request, even where the
    // operator separately enabled the ordinary Go brief's agenda.
    const agendaId = 'fu-' + 'a'.repeat(48);
    let agendaReads = 0;
    const query = pg.Client.prototype.query;
    t.mock.method(pg.Client.prototype, 'query', function (statement, ...rest) {
      const pending = query.call(this, statement, ...rest);
      if (typeof statement !== 'string' || !statement.includes('FROM research_follow_up_events'))
        return pending;
      agendaReads++;
      return pending.then((report) => ({
        ...report,
        rows: [{ id: agendaId, revision: 1, due_at: new Date(first).toISOString() }]
      }));
    });
    const env = {
      ETF_GUI_PROVIDER_KEY: 'synthetic-go-only',
      ETF_OPENAI_API_KEY: 'synthetic-openai-only',
      ETF_GUI_DAILY_FOLLOW_UPS: '1',
      ETF_GUI_DAILY_AUTORUN: '1'
    };
    const liveConfig = {
      gateway: {
        provider: 'opencode-go-owner',
        endpoint: go,
        model: 'fake-go',
        apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
      },
      openAIBackup: { profile: 'owner-gpt-6-1-terra@1', maxOutputTokens: 1024, maxAttempts: 6 },
      limits: { model: 3 }
    };
    const workspace = await dailyHttpWorkspace(t, {
      postgres,
      env,
      liveConfig,
      prefix: 'daily-openai-schedule'
    });
    const web = await workspace.launch({ processRole: 'web', dailyClock: () => now });
    const cfg = await inspectResearchProject({ projectDir: workspace.projectDir });
    t.after(async () => {
      for (const worker of workers) await worker.close();
    });
    const worker = async (enabled) => {
      const launched = await startLocalScheduledWorker({
        projectDir: workspace.projectDir,
        env: { ...env, ...(enabled ? { ETF_GUI_DAILY_OPENAI_RECURRING: '1' } : {}) },
        liveConfig,
        dailyClock: () => now,
        async fetchImpl(url, init) {
          const target = String(url);
          const body = JSON.parse(init.body);
          assert.equal(init.method, 'POST');
          if (target === go) {
            assert.match(init.body, /DEFAULT WATCH/);
            assert.ok(init.body.includes(agendaId));
            calls.push('go');
            return Response.json({
              choices: [
                {
                  message: { role: 'assistant', content: 'Synthetic default response.' },
                  finish_reason: 'stop'
                }
              ]
            });
          }
          assert.equal(target, responses);
          assert.equal(body.model, model);
          assert.equal(body.service_tier, 'default');
          assert.equal(body.max_output_tokens, 512);
          assert.ok(Buffer.byteLength(init.body) <= approval.maxInputBytes);
          assert.match(init.body, /SELECTED WATCH/);
          assert.doesNotMatch(init.body, /DEFAULT WATCH|SYNTHETIC ORIGINAL/);
          assert.ok(!init.body.includes(agendaId));
          assert.doesNotMatch(init.body, /due follow-up metadata/);
          calls.push('openai');
          return Response.json({
            object: 'response',
            model,
            status: 'completed',
            service_tier: 'default',
            output: [
              {
                type: 'message',
                role: 'assistant',
                status: 'completed',
                content: [{ type: 'output_text', text: 'SYNTHETIC ORIGINAL' }]
              }
            ],
            usage: {
              input_tokens: 30,
              output_tokens: 10,
              ...(now < first + day ? { total_tokens: 40 } : {})
            }
          });
        }
      });
      workers.push(launched);
      return launched;
    };
    const create = async (question, localTime) => {
      const res = await web.post('/api/daily-watch', { question, localTime, enabled: true });
      assert.equal(res.status, 201);
      return (await res.json()).id;
    };
    const ordinary = await create('【早报】DEFAULT WATCH', '09:00');
    const selected = await create('【早报】SELECTED WATCH', '09:01');
    const revoked = await create('【早报】REVOKED WATCH', '09:02');
    const stale = await create('【早报】EDITED WATCH', '09:03');
    const forged = await web.post('/api/daily-watch', {
      question: '【早报】forged',
      localTime: '09:04',
      enabled: true,
      provider: 'openai-responses@1'
    });
    assert.equal(forged.status, 400);
    const enabled = await worker(true);
    const admin = enabled.dailyOpenAIProvider;
    const approve = async (id) => admin.approve(id, await admin.watchRevision(id), approval);
    const initialRevision = await admin.watchRevision(selected);
    await admin.approve(selected, initialRevision, approval);
    const approvedRevision = await admin.watchRevision(selected);
    assert.notEqual(approvedRevision, initialRevision);
    await assert.rejects(
      admin.approve(selected, initialRevision, { ...approval, maxOutputTokens: 1024 }),
      { code: 'DAILY_OPENAI_SCHEDULE_APPROVAL_INVALID' }
    );
    await assert.rejects(
      admin.approve(selected, approvedRevision, { ...approval, maxOutputTokens: 1024 }),
      { code: 'DAILY_OPENAI_SCHEDULE_APPROVAL_EXISTS' }
    );
    await approve(revoked);
    await approve(stale);
    await admin.revoke(revoked, await admin.watchRevision(revoked));
    const staleRevision = await admin.watchRevision(stale);
    const edited = await fetch(web.origin + '/api/daily-watch/' + stale, {
      method: 'POST',
      headers: { origin: web.origin, 'content-type': 'application/json' },
      body: JSON.stringify({ question: '【早报】EDITED WATCH', localTime: '09:04', enabled: true })
    });
    assert.equal(edited.status, 200);
    await assert.rejects(admin.approve(stale, staleRevision, approval), {
      code: 'DAILY_OPENAI_SCHEDULE_APPROVAL_INVALID'
    });
    const get = async (id) => (await web.daily()).items.find((row) => row.id === id);
    const sweeps = async (host) => {
      for (let i = 0; i < 4; i++) await host.sweepDaily();
    };
    now = first + 5 * 60_000;
    // Mirror an older Worker's non-import claim SQL, with no new binding field.
    // Real scoped PG vetoes opted, revoked and edited rows without consuming the slot.
    for (const [id, local] of [
      [selected, '09:01'],
      [revoked, '09:02'],
      [stale, '09:04']
    ]) {
      const { date, instant } = dailySlot(now, local);
      const old = await dailyTransaction(
        { connectionString: process.env.OPEN_ETF_TEST_POSTGRES_URL, workspace: cfg.projectId },
        false,
        (tx) =>
          tx.query(
            `INSERT INTO daily_occurrence(watch_id,day,instant,question,conversation_id,message_id,status,email_state,email_version,question_revision)
         SELECT id,$2,$3,question,$4,$5,'claimed','off',NULL,question_revision FROM daily_watch WHERE id=$1
         ON CONFLICT(scope,watch_id,day) DO NOTHING`,
            [id, date, instant, 'daily-' + id + '-' + date.slice(0, 4), 'day-' + date]
          )
      );
      assert.equal(old.rowCount, 0, 'the old admission route does not create a second authority');
    }
    await sweeps(enabled);
    assert.equal(agendaReads, 1, 'Only the default Go brief can read the agenda');
    assert.deepEqual(calls, ['go', 'openai']);
    assert.deepEqual(
      (await get(ordinary)).history.map((x) => x.status),
      ['completed']
    );
    assert.equal((await get(stale)).history.length, 0);
    assert.equal((await get(revoked)).history.length, 0);
    const [finished] = (await get(selected)).history;
    assert.equal(finished.emailStatus, 'off');
    assert.equal(finished.status, 'completed');
    const entry = { projectDir: workspace.projectDir, runId: finished.runId };
    const original = await readResearchOutput(entry);
    assert.match(JSON.stringify(original), /SYNTHETIC ORIGINAL/);
    const known = await inspectResearchTask(entry);
    assert.equal(
      known.definition.authorization.dailyOpenAIPrimary.profile,
      'scheduled-daily-openai-primary@1'
    );
    assert.equal(known.run.rootUsage.model, 1);
    assert.equal(known.run.snapshot.gatewayOutcome, 'settled');
    assert.equal(
      known.definition.authorization.dailyOpenAIPrimary.approvedData,
      approval.approvedData
    );
    assert.equal(
      known.definition.authorization.dailyOpenAIPrimary.approvedCost,
      approval.approvedCost
    );
    assert.deepEqual(known.run.snapshot.proposal?.usage, {
      prompt_tokens: 30,
      completion_tokens: 10,
      total_tokens: 40
    });
    assert.equal(
      (await inspectResearchProject({ projectDir: workspace.projectDir })).configSha256,
      cfg.configSha256
    );
    await enabled.close();

    now += day;
    const unavailable = await worker(false);
    assert.equal(unavailable.dailyOpenAIProvider, undefined);
    await sweeps(unavailable);
    assert.deepEqual(calls, ['go', 'openai', 'go']);
    assert.equal((await get(selected)).history.length, 1);
    await unavailable.close();

    const cold = await worker(true);
    await sweeps(cold);
    assert.deepEqual(calls, ['go', 'openai', 'go', 'openai']);
    const [unresolved, prior] = (await get(selected)).history;
    assert.deepEqual(prior, finished);
    assert.notEqual(unresolved.runId, prior.runId);
    // HTTP completed, but no total token count: not a complete usage receipt.
    assert.equal(unresolved.status, 'failed');
    assert.equal(unresolved.emailStatus, 'off');
    const unknown = { projectDir: workspace.projectDir, runId: unresolved.runId };
    const recorded = await inspectResearchTask(unknown);
    assert.notEqual(
      recorded.definition.authorization.dailyOpenAIPrimary.approvalSha256,
      known.definition.authorization.dailyOpenAIPrimary.approvalSha256
    );
    assert.equal(recorded.run.snapshot.gatewayOutcome, 'unknown');
    assert.equal(recorded.run.rootUsage.model, 1);
    const coldTickets = await inspectResearchCapacity(unknown);
    assert.equal(coldTickets.requests.length, 1);
    assert.equal(coldTickets.requests[0].state, 'unknown');
    await cold.close();
    const recovered = await worker(true);
    await sweeps(recovered);
    assert.deepEqual(calls, ['go', 'openai', 'go', 'openai']);
    assert.deepEqual(await readResearchOutput(entry), original);
    assert.deepEqual(await inspectResearchCapacity(unknown), coldTickets);
    await recovered.close();
  }
);

dailyHttpCase(
  'a changed Project or a revoked grant blocks transport; only the unresolved dispatch fence is held',
  async (t, postgres) => {
    const env = {
      ETF_GUI_PROVIDER_KEY: 'synthetic-go-only',
      ETF_OPENAI_API_KEY: 'synthetic-openai-only',
      ETF_GUI_DAILY_AUTORUN: '1',
      ETF_GUI_DAILY_OPENAI_RECURRING: '1'
    };
    const liveConfig = {
      gateway: {
        provider: 'opencode-go-owner',
        endpoint: go,
        model: 'fake-go',
        apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
      },
      openAIBackup: { profile: 'owner-gpt-6-1-terra@1', maxOutputTokens: 1024, maxAttempts: 6 },
      limits: { model: 2 }
    };
    let now = first - 5 * 60_000;
    let transport = 0;
    const workspace = await dailyHttpWorkspace(t, {
      postgres,
      env,
      liveConfig,
      prefix: 'daily-openai-revoke'
    });
    const web = await workspace.launch({ processRole: 'web', dailyClock: () => now });
    const retry = await startLocalScheduledWorker({
      projectDir: workspace.projectDir,
      env,
      liveConfig,
      dailyClock: () => now,
      async fetchImpl() {
        transport++;
        throw new Error('unsafe synthetic dispatch');
      }
    });
    t.after(() => retry.close());
    const created = await web.post('/api/daily-watch', {
      question: '【早报】REVOKE TEST',
      localTime: '09:00',
      enabled: true
    });
    assert.equal(created.status, 201);
    const { id } = await created.json();
    const admin = retry.dailyOpenAIProvider;
    const grant = (startsAtMs) => ({
      ...approval,
      startsAtMs,
      expiresAtMs: startsAtMs + 10 * 60_000
    });
    await admin.approve(id, await admin.watchRevision(id), grant(first - 60_000));
    const projectDir = workspace.projectDir;
    const originalConfig = await inspectResearchProject({ projectDir });
    let denyAt = 'config';
    const configCommits = new WeakSet();
    const intercepted = [];
    const query = pg.Client.prototype.query;
    t.mock.method(pg.Client.prototype, 'query', function (statement, values, ...rest) {
      const pending = query.call(this, statement, values, ...rest);
      if (statement === 'COMMIT' && configCommits.delete(this)) {
        return pending.then(async (result) => {
          intercepted.push('config');
          const changed = await updateResearchProject({
            projectDir,
            expectedConfigSha256: originalConfig.configSha256,
            config: {
              ...originalConfig.config,
              limits: { ...originalConfig.config.limits, model: 3 }
            }
          });
          assert.notEqual(changed.configSha256, originalConfig.configSha256);
          return result;
        });
      }
      const identified =
        typeof statement === 'string' &&
        (denyAt === 'dispatched'
          ? statement.includes('SET state=$1,updated_at=$2') && values?.[0] === 'dispatched'
          : statement.includes("SET state='admitted',updated_at=$1"));
      if (!identified) return pending;
      return pending.then(async (result) => {
        if (result.rowCount === 1) {
          if (denyAt === 'config') configCommits.add(this);
          else {
            intercepted.push(denyAt);
            await admin.revoke(id, await admin.watchRevision(id));
          }
        }
        return result;
      });
    });
    const inspect = async () => {
      const [attempt] = (await web.daily()).items[0].history;
      const task = { projectDir: workspace.projectDir, runId: attempt.runId };
      return {
        attempt,
        run: (await inspectResearchTask(task)).run,
        requests: (await inspectResearchCapacity(task)).requests
      };
    };
    now = first;
    await retry.sweepDaily();
    const changedProject = await inspect();
    assert.equal(changedProject.requests.length, 1);
    assert.equal(changedProject.requests[0].state, 'cancelled');
    assert.equal(changedProject.run.snapshot.gatewayOutcome, 'settled');
    await updateResearchProject({
      projectDir,
      expectedConfigSha256: (await inspectResearchProject({ projectDir })).configSha256,
      config: originalConfig.config
    });
    now = first + day - 5 * 60_000;
    await assert.rejects(
      admin.approve(id, await admin.watchRevision(id), grant(first + day - 60_000)),
      {
        code: 'DAILY_OPENAI_SCHEDULE_APPROVAL_EXISTS'
      }
    );
    await admin.revoke(id, await admin.watchRevision(id));
    await admin.approve(id, await admin.watchRevision(id), grant(first + day - 60_000));
    denyAt = 'admitted';
    now = first + day;
    await retry.sweepDaily();
    const beforeDispatch = await inspect();
    assert.equal(beforeDispatch.requests.length, 1);
    assert.equal(beforeDispatch.requests[0].state, 'cancelled');
    assert.equal(beforeDispatch.run.snapshot.gatewayOutcome, 'settled');
    assert.equal(beforeDispatch.run.rootUsage.model, 1);
    assert.equal(beforeDispatch.attempt.emailStatus, 'off');

    now = first + 2 * day - 5 * 60_000;
    await admin.approve(id, await admin.watchRevision(id), grant(first + 2 * day - 60_000));
    denyAt = 'dispatched';
    now = first + 2 * day;
    await retry.sweepDaily();
    const afterLocalFence = await inspect();
    assert.equal(afterLocalFence.requests.length, 1);
    assert.equal(afterLocalFence.requests[0].state, 'unknown');
    assert.equal(afterLocalFence.run.snapshot.gatewayOutcome, 'unknown');
    assert.equal(afterLocalFence.run.rootUsage.model, 1);
    assert.equal(afterLocalFence.attempt.emailStatus, 'off');
    await retry.sweepDaily();
    assert.deepEqual(await inspect(), afterLocalFence);
    assert.deepEqual(intercepted, ['config', 'admitted', 'dispatched']);
    assert.equal(transport, 0);
    await retry.close();
  }
);

dailyHttpCase(
  'adding digest consent later never sends the original research-only OpenAI occurrence',
  async (t, postgres) => {
    let now = first - 5 * 60_000;
    const calls = [];
    const deliveries = [];
    const env = {
      ETF_GUI_PROVIDER_KEY: 'synthetic-go-only',
      ETF_OPENAI_API_KEY: 'synthetic-openai-only',
      ETF_GUI_DAILY_AUTORUN: '1'
    };
    const liveConfig = {
      gateway: {
        provider: 'opencode-go-owner',
        endpoint: go,
        model: 'fake-go',
        apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
      },
      openAIBackup: { profile: 'owner-gpt-6-1-terra@1', maxOutputTokens: 1024, maxAttempts: 6 },
      limits: { model: 3 }
    };
    const ownerDailyDigest = {
      version: 'synthetic-digest-no-network',
      recipientPreview: 'f***@test.invalid',
      async deliver(value) {
        assert.equal(await value.confirmCurrent(), true);
        deliveries.push(value.rows);
        return { status: 'not-dispatched' };
      }
    };
    const workspace = await dailyHttpWorkspace(t, {
      postgres,
      env,
      liveConfig,
      prefix: 'openai-digest-consent-boundary'
    });
    const web = await workspace.launch({
      processRole: 'web',
      dailyClock: () => now,
      ownerDailyDigest
    });
    const worker = await startLocalScheduledWorker({
      projectDir: workspace.projectDir,
      env: { ...env, ETF_GUI_DAILY_OPENAI_RECURRING: '1' },
      liveConfig,
      dailyClock: () => now,
      ownerDailyDigest,
      async fetchImpl(url, init) {
        const target = String(url);
        calls.push(target);
        if (target === go) {
          assert.match(init.body, /ORDINARY DIGEST/);
          return Response.json({
            choices: [
              {
                finish_reason: 'stop',
                message: { role: 'assistant', content: 'ORDINARY ORIGINAL' }
              }
            ]
          });
        }
        assert.equal(target, responses);
        assert.match(init.body, /SELECTED NO DIGEST/);
        return Response.json({
          object: 'response',
          model,
          status: 'completed',
          service_tier: 'default',
          output: [
            {
              type: 'message',
              role: 'assistant',
              status: 'completed',
              content: [{ type: 'output_text', text: 'OPENAI ORIGINAL' }]
            }
          ],
          usage: { input_tokens: 30, output_tokens: 10, total_tokens: 40 }
        });
      }
    });
    t.after(() => worker.close());
    const token = (await web.daily()).digest.consentToken;
    assert.equal(
      (
        await web.post('/api/daily-digest', {
          enabled: true,
          localTime: '10:00',
          consentToken: token
        })
      ).status,
      200
    );
    const ordinaryResponse = await web.post('/api/daily-watch', {
      question: '【早报】ORDINARY DIGEST',
      localTime: '09:00',
      enabled: true,
      digestEnabled: true,
      digestConsentToken: token
    });
    assert.equal(ordinaryResponse.status, 201);
    const ordinary = (await ordinaryResponse.json()).id;
    const selectedInput = {
      question: '【早报】SELECTED NO DIGEST',
      localTime: '09:01',
      enabled: true
    };
    const selectedResponse = await web.post('/api/daily-watch', selectedInput);
    assert.equal(selectedResponse.status, 201);
    const selected = (await selectedResponse.json()).id;
    const admin = worker.dailyOpenAIProvider;
    await admin.approve(selected, await admin.watchRevision(selected), approval);

    now = first + 2 * 60_000;
    await worker.sweepDaily();
    await worker.sweepDaily();
    assert.deepEqual(calls, [go, responses]);
    const getSelected = async () => (await web.daily()).items.find((row) => row.id === selected);
    const [before] = (await getSelected()).history;
    assert.equal(before.status, 'completed');
    assert.equal(before.emailStatus, 'off');
    assert.ok(before.runId);

    now = first + 4 * 60_000;
    const updated = await web.post('/api/daily-watch/' + selected, {
      ...selectedInput,
      digestEnabled: true,
      digestConsentToken: token
    });
    assert.equal(updated.status, 200);
    assert.equal((await getSelected()).digestEnabled, true);
    now = first + 60 * 60_000;
    await worker.sweepDigest();

    assert.equal(deliveries.length, 1, 'ordinary digest still runs');
    assert.deepEqual(
      deliveries[0].map(({ status, watchId }) => ({ status, watchId })),
      [{ status: 'completed', watchId: ordinary }],
      'the existing original OpenAI occurrence is not a member of the later digest'
    );
    assert.deepEqual(calls, [go, responses]);
    assert.deepEqual((await getSelected()).history, [before], 'the original is not rewritten');
  }
);

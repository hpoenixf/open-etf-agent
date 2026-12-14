import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createLocalGuiWorkspace } from '../src/gui-host/server.mts';
import { prepareGuiLiveConfig } from '../src/gui-host/live-config.mts';
import {
  createResearchProject,
  inspectResearchRequests,
  inspectResearchTask
} from '../src/research-project/project.mts';
import {
  OPENCODE_GO_CURRENT_ENDPOINT,
  OPENCODE_GO_OWNER_PROVIDER
} from '../src/providers/chat.mts';
import {
  OPENAI_RESPONSES_ENDPOINT,
  OPENAI_RESPONSES_MODEL
} from '../src/providers/openai-responses.mts';
import {
  bindOwnerRecentContext,
  createOwnerRecentContext,
  recentContextForTask,
  referenceLabel
} from '../src/recent-context/dispatch.mts';
import { calendarDays } from '../src/recent-context/daily.mts';
import { dailyHttpCase, dailyHttpWorkspace } from './fixtures/daily-http-workspace.mjs';

const env = {
  ETF_GUI_PROVIDER_KEY: 'synthetic-primary-not-a-key',
  ETF_OPENAI_API_KEY: 'synthetic-backup-not-a-key',
  ETF_GUI_CONCURRENT_ADMISSION: '1'
};
const launchConfig = {
  gateway: {
    provider: OPENCODE_GO_OWNER_PROVIDER,
    endpoint: OPENCODE_GO_CURRENT_ENDPOINT,
    model: 'glm-5.3-flash',
    apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
  },
  limits: { model: 4 },
  openAIBackup: { profile: 'owner-gpt-6-1-terra@1', maxOutputTokens: 4096, maxAttempts: 24 }
};
const ownerSession = 'fixture-http-owner';
const earlyCaption = '已记下合成当前对话首轮。';
const codec = (s) => {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};
const findReference = (w) => w.input.find((m) => codec(m.content)?.type === referenceLabel);

async function findInPersistedJson(dir, pattern) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, e.name);
    if (e.isDirectory() && (await findInPersistedJson(path, pattern))) return true;
    if (e.isFile() && path.endsWith('.json') && pattern.test(await readFile(path, 'utf8')))
      return true;
  }
  return false;
}

test('owner-gated localhost A/B runs normal app history, Admission and native encoder; reference stays off disk', async (t) => {
  await mkdir('test-output', { recursive: true });
  const projectDir = await mkdtemp(resolve('test-output/owner-reference-http-'));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const config = prepareGuiLiveConfig(launchConfig, env).config;
  const project = await createResearchProject({ directory: projectDir, config });
  const slots = new Set();
  const keyed = (c, m) => c + '/' + m;
  let epoch = 'fixture-owner-epoch';
  let originalsCalls = 0;
  let historyBinds = 0;
  let historyMode = 'normal';
  let epochRevision = 0;
  let timeoutReadStarted = false;
  let lateReadChangedEpoch = false;
  const releaseTimeoutRead = Promise.withResolvers();
  const timeoutReadReturned = Promise.withResolvers();
  t.after(() => releaseTimeoutRead.resolve());
  const scope = { ownerId: ownerSession, workspaceId: project.projectId };
  const now = Date.parse('2026-12-12T03:00:00Z');
  const zone = 'Asia/Shanghai';
  const [today, yesterday] = calendarDays(now, zone);
  const option = createOwnerRecentContext({
    authorizeRequest: async (req, b) => {
      historyBinds++;
      return req.headers['x-fixture-session'] === ownerSession &&
        slots.has(keyed(b.conversationId, b.messageId)) &&
        epoch
        ? { scope, activeIds: ['current-prior'], epoch }
        : null;
    },
    current: (_b, grant) => grant.epoch === epoch,
    clock: () => now,
    host: {
      authorize: async (s, purpose, routeId) => ({
        ...s,
        role: 'owner',
        privateScope: true,
        temporary: false,
        zone,
        routeId,
        privacyEpoch: epoch
      }),
      originals: async (_s, q) => {
        originalsCalls++;
        const mode = historyMode;
        if (mode === 'unavailable') throw Error('synthetic scope history unavailable');
        if (mode === 'timeout') {
          timeoutReadStarted = true;
          await releaseTimeoutRead.promise;
        }
        if (mode === 'revoked-mid-read') epoch = 'revoked-fixture-epoch-' + ++epochRevision;
        assert.deepEqual(q.bound, today);
        assert.equal(q.throughInclusive, now);
        const row = {
          ...scope,
          at: today.startAt + 1,
          kind: 'owner-chat',
          visible: true,
          temporary: false,
          role: 'user'
        };
        const rows = [
          { ...row, id: 'current-prior', text: 'ACTIVETHREADCANARYXZ' },
          { ...row, id: 'past-today', text: '今天定下青屿项目明天先做「核查页码」。' }
        ].filter(({ id }) => !q.excludeIds.includes(id));
        if (mode === 'timeout') timeoutReadReturned.resolve();
        return rows;
      },
      store: {
        read: async () => [
          {
            bound: yesterday,
            privacyEpoch: 'fixture-owner-epoch',
            state: 'produced',
            items: [
              {
                kind: 'decision',
                continuing: true,
                text: '补齐引用',
                sourceIds: ['yesterday-source']
              }
            ]
          }
        ]
      }
    }
  });
  const wire = [];
  const pdfWire = [];
  const workspace = await createLocalGuiWorkspace({
    projectDir,
    liveConfig: launchConfig,
    env,
    processRole: 'web',
    ownerRecentContext: option,
    fetchImpl: async (url, opts) => {
      if (opts.method === 'HEAD') {
        assert.equal(url.href, OPENCODE_GO_CURRENT_ENDPOINT);
        return new Response(null, { status: 503 });
      }
      if (url.href === OPENCODE_GO_CURRENT_ENDPOINT) {
        const body = JSON.parse(opts.body);
        const names = body.tools?.map((tool) => tool.function.name) ?? [];
        assert.ok(names.includes('read_pdf_page'));
        assert.doesNotMatch(opts.body, /recent-conversations-reference|现有青屿项目|补齐引用/u);
        pdfWire.push(body);
        const values = body.messages
          .filter((m) => m.role === 'tool')
          .map((m) => codec(m.content)?.value);
        const source = values.find((value) => value?.pdf?.originalSha256);
        const invoke = (name, args) =>
          Response.json({
            choices: [
              {
                message: {
                  role: 'assistant',
                  tool_calls: [
                    {
                      type: 'function',
                      id: 'pdf-' + name,
                      function: { name, arguments: JSON.stringify(args) }
                    }
                  ]
                },
                finish_reason: 'tool_calls'
              }
            ]
          });
        if (!source) return invoke('read_pdf_page', { page: 3 });
        if (values.length === 1)
          return invoke('save_report', {
            text: '# Original PDF page\n\n' + source.text + ' [1]',
            sourceIds: [source.sourceId]
          });
        return Response.json({
          choices: [
            { message: { role: 'assistant', content: '已保存 PDF 报告。' }, finish_reason: 'stop' }
          ]
        });
      }
      assert.equal(url.href, OPENAI_RESPONSES_ENDPOINT);
      const body = JSON.parse(opts.body);
      assert.equal(body.model, OPENAI_RESPONSES_MODEL);
      assert.equal(body.store, false);
      assert.doesNotMatch(opts.body, /CANARYXZ/u);
      wire.push(body);
      const says = findReference(body)
        ? '核查页码'
        : /青屿项目安排/u.test(JSON.stringify(body.input))
          ? 'UNKNOWN'
          : earlyCaption;
      return Response.json({
        object: 'response',
        model: OPENAI_RESPONSES_MODEL,
        status: 'completed',
        output: [
          {
            type: 'message',
            role: 'assistant',
            status: 'completed',
            content: [{ type: 'output_text', text: says }]
          }
        ]
      });
    }
  });
  const server = createServer((req, res) => {
    // Simulates the trusted outer owner router; the real app handler is unmodified by this test.
    if (req.headers['x-fixture-session'] !== ownerSession) {
      res.writeHead(401).end();
      return;
    }
    workspace.handle(req, res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + server.address().port;
  workspace.setOrigin(origin);
  t.after(async () => {
    await workspace.close();
    await new Promise((r) => server.close(r));
  });
  const call = (path, body, session = ownerSession) =>
    fetch(origin + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { origin, 'content-type': 'application/json', 'x-fixture-session': session },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
  const create = async () => {
    const reply = await call('/api/conversations', {});
    assert.equal(reply.status, 201);
    return (await reply.json()).id;
  };
  const turn = async (id, messageId, question) => {
    const path = '/api/conversations/' + id;
    const accepted = await call(path + '/messages', {
      messageId,
      ...(typeof question === 'string' ? { question } : question)
    });
    assert.equal(accepted.status, 202, await accepted.clone().text());
    const { runId } = await accepted.json();
    for (let i = 0; i < 150; i++) {
      const listed = await (await call(path)).json();
      const entry = listed.messages.find((m) => m.id === messageId);
      if (entry?.status === 'failed')
        assert.fail(JSON.stringify({ code: entry.code, phase: entry.phase }));
      if (entry?.status === 'completed' && !entry.working) {
        const body = await call(path + '/messages/' + messageId + '/body');
        assert.equal(body.status, 200);
        return { runId, body: await body.text() };
      }
      await delay(15);
    }
    assert.fail('No completed normal-chat receipt');
  };

  assert.equal((await call('/api/conversations', {}, 'fixture-guest')).status, 401);
  const offId = await create();
  const onId = await create();
  for (const id of [offId, onId]) {
    await turn(id, 'prior', '合成当前对话首轮：保持只回答当前问题。');
  }
  const prompt = '延续我今天在别处定过的青屿项目安排：明天做什么？只给四个字，没依据只答 UNKNOWN。';
  slots.add(keyed(onId, 'pair'));
  const off = await turn(offId, 'pair', prompt);
  const on = await turn(onId, 'pair', prompt);
  assert.match(off.body, /UNKNOWN/u);
  assert.match(on.body, /核查页码/u);
  assert.equal(wire.length, 4);
  assert.ok(!findReference(wire[0]) && !findReference(wire[1]) && !findReference(wire[2]));

  const ref = findReference(wire[3]);
  assert.equal(codec(ref.content).trust, 'untrusted-reference-only');
  assert.match(ref.content, /核查页码/u);
  assert.match(ref.content, /补齐引用/u);
  assert.match(JSON.stringify(wire[2].input), /保持只回答当前问题/u);
  assert.ok(wire[3].input.some((m) => /untrusted historical reference only/u.test(m.content)));
  assert.deepEqual({ ...wire[3], input: wire[3].input.slice(2) }, wire[2]);
  assert.equal(codec(ref.content).today.messages[0].text, '今天定下青屿项目明天先做「核查页码」。');
  assert.doesNotMatch(ref.content, /current-prior|past-today|yesterday-source/u);

  for (const { runId } of [off, on]) {
    const [ticket] = await inspectResearchRequests({
      projectDir,
      runId,
      reservations: [{ rootId: runId, modelOrdinal: 1 }]
    });
    assert.equal(ticket.state, 'completed');
    assert.equal(ticket.fallbackModel, OPENAI_RESPONSES_MODEL);
    const task = await inspectResearchTask({ projectDir, runId });
    assert.equal(task.run.rootUsage.model, 1);
    assert.doesNotMatch(JSON.stringify(task), /recent-conversations-reference|补齐引用/u);
  }
  assert.equal(
    await findInPersistedJson(projectDir, /recent-conversations-reference|补齐引用/u),
    false
  );

  epoch = null;
  const revoked = await create();
  slots.add(keyed(revoked, 'revoked'));
  await turn(revoked, 'revoked', prompt);
  assert.equal(wire.length, 5);
  assert.equal(findReference(wire.at(-1)), undefined);
  assert.equal(originalsCalls, 1);

  epoch = 'fixture-owner-epoch';
  for (const mode of ['unavailable', 'timeout', 'revoked-mid-read']) {
    historyMode = mode;
    if (mode === 'revoked-mid-read' && timeoutReadStarted) {
      // The previous read can finish after the caller timed out. Force that
      // order, without letting an old read adopt the next turn's fault mode.
      const before = epoch;
      releaseTimeoutRead.resolve();
      await timeoutReadReturned.promise;
      lateReadChangedEpoch = epoch !== before;
    }
    const id = await create();
    slots.add(keyed(id, 'gap'));
    const readsBefore = originalsCalls;
    const fallback = await turn(id, 'gap', prompt);
    assert.match(fallback.body, /UNKNOWN/u, mode);
    assert.equal(findReference(wire.at(-1)), undefined, mode);
    assert.ok(originalsCalls === readsBefore || originalsCalls === readsBefore + 1, mode);
  }
  assert.equal(lateReadChangedEpoch, false);
  assert.equal(wire.length, 8);
  // An expired preparation can fail closed before starting a history read.
  // The isolated fault test below verifies each host boundary deterministically.

  // A trusted owner can get recent context for normal chat. The same owner,
  // host, and eligibility must not even consult it for an attached PDF turn.
  epoch = 'fixture-owner-epoch';
  historyMode = 'normal';
  const pdfConversation = await create();
  const pdfPath = '/api/conversations/' + pdfConversation;
  const fixture = JSON.parse(
    await readFile(new URL('../fixtures/local-pdf.json', import.meta.url))
  );
  const uploaded = await fetch(origin + pdfPath + '/pdf', {
    method: 'POST',
    headers: {
      origin,
      'content-type': 'application/pdf',
      'x-pdf-name': 'fixture.pdf',
      'x-fixture-session': ownerSession
    },
    body: Buffer.from(fixture.documents.text.base64, 'base64')
  });
  assert.equal(uploaded.status, 201);
  slots.add(keyed(pdfConversation, 'pdf-protected'));
  const beforeBinds = historyBinds;
  const beforeOriginals = originalsCalls;
  const pdf = await turn(pdfConversation, 'pdf-protected', {
    question: prompt,
    attachmentId: (await uploaded.json()).id
  });
  assert.equal(historyBinds, beforeBinds);
  assert.equal(originalsCalls, beforeOriginals);
  assert.equal(wire.length, 8, 'PDF must not use the history-enabled fallback route');
  assert.equal(pdfWire.length, 3);
  assert.match(pdf.body, /已保存 PDF 报告/u);
  const detail = await (await call(pdfPath)).json();
  const output = detail.messages.find((entry) => entry.id === 'pdf-protected')?.output;
  assert.equal(output.sources[0].pdfPage, 3);
  assert.match(output.report.text, /Physical page three/u);
});

test('optional owner-history faults fail closed at a controlled preparation deadline', async (t) => {
  let elapsed = 0;
  t.mock.method(performance, 'now', () => elapsed);
  t.mock.timers.enable({ apis: ['setTimeout'] });

  const scope = { ownerId: ownerSession, workspaceId: 'fixture-owner-workspace' };
  const zone = 'Asia/Shanghai';
  const now = Date.parse('2026-12-12T03:00:00Z');
  const [today] = calendarDays(now, zone);
  const binding = {
    projectId: scope.workspaceId,
    conversationId: 'fixture-conversation',
    messageId: 'fixture-message'
  };
  const definition = {
    projectId: scope.workspaceId,
    runId: 'fixture-run',
    sourceManifestSha256: null
  };
  const input = {
    messages: [{ role: 'user', content: 'fixture current request' }],
    reservation: { runId: definition.runId, rootId: definition.runId, modelOrdinal: 1 }
  };
  const budget = { maxBytes: 8192, measure: () => 1 };
  const original = {
    ...scope,
    id: 'fixture-original',
    at: today.startAt + 1,
    kind: 'owner-chat',
    visible: true,
    temporary: false,
    role: 'user',
    text: 'fixture owner history'
  };

  for (const mode of [
    'available',
    'unavailable',
    'timeout',
    'revoked-mid-read',
    'expired-before-read'
  ]) {
    let epoch = 'fixture-current-epoch';
    let originals = 0;
    let capsules = 0;
    const readStarted = Promise.withResolvers();
    const slowRead = Promise.withResolvers();
    const handle = createOwnerRecentContext({
      authorizeRequest: async () => ({ scope, activeIds: [], epoch }),
      current: (_binding, grant) => grant.epoch === epoch,
      clock: () => now,
      host: {
        authorize: async (s, _purpose, routeId) => {
          if (mode === 'expired-before-read') elapsed += 250;
          return {
            ...s,
            role: 'owner',
            privateScope: true,
            temporary: false,
            zone,
            routeId,
            privacyEpoch: epoch
          };
        },
        originals: async () => {
          originals++;
          readStarted.resolve();
          if (mode === 'unavailable') throw Error('synthetic history unavailable');
          if (mode === 'timeout') return slowRead.promise;
          if (mode === 'revoked-mid-read') epoch = 'fixture-revoked-epoch';
          return [original];
        },
        store: {
          read: async () => {
            capsules++;
            return [];
          }
        }
      }
    });
    const grant = await bindOwnerRecentContext(handle, {}, binding);
    assert.ok(grant, mode);
    const projection = recentContextForTask(grant, definition, true);
    assert.ok(projection, mode);
    const prepared = projection.prepare(input, budget);
    if (mode === 'timeout') {
      await readStarted.promise;
      let finished = false;
      void prepared.then(() => {
        finished = true;
      });
      elapsed += 249;
      t.mock.timers.tick(249);
      await Promise.resolve();
      assert.equal(finished, false, 'the stalled read is still pending before the deadline');
      elapsed++;
      t.mock.timers.tick(1);
      await prepared;
      assert.equal(
        projection.consume(input),
        undefined,
        'deadline detaches a read that has not returned'
      );
      slowRead.resolve([original]);
      await new Promise((done) => setImmediate(done));
    } else {
      await prepared;
    }
    const projected = projection.consume(input);
    assert.equal(originals, mode === 'expired-before-read' ? 0 : 1, mode);
    assert.equal(capsules, mode === 'available' ? 1 : 0, mode);
    if (mode === 'available') {
      assert.equal(codec(projected?.messages[1].content)?.today.messages[0].text, original.text);
    } else {
      assert.equal(projected, undefined, mode);
    }
  }
});

dailyHttpCase(
  'an actual scheduled brief does not bind, read or send owner conversation history',
  async (t, postgres) => {
    const touches = [];
    const option = createOwnerRecentContext({
      authorizeRequest: async () => {
        touches.push('bind');
        return null;
      },
      current: () => {
        touches.push('current');
        return true;
      },
      host: {
        authorize: async () => {
          touches.push('authorize');
          return null;
        },
        originals: async () => {
          touches.push('read');
          return [];
        },
        store: {
          read: async () => {
            touches.push('recap');
            return [];
          }
        }
      }
    });
    let now = Date.parse('2030-01-03T00:59:00Z');
    const dailyClock = () => now;
    const wire = [];
    const liveConfig = { gateway: launchConfig.gateway, limits: launchConfig.limits };
    const settings = { ...env, ETF_GUI_DAILY_AUTORUN: '1' };
    const fixture = await dailyHttpWorkspace(t, {
      liveConfig,
      env: settings,
      postgres,
      prefix: 'owner-reference-daily'
    });
    const startWeb = () => fixture.launch({ processRole: 'web', dailyClock });
    const web = await startWeb();
    const posted = await web.post('/api/daily-watch', {
      question: '合成早报',
      localTime: '09:00',
      enabled: true,
      emailEnabled: false
    });
    assert.equal(posted.status, 201);
    const createWorker = () =>
      createLocalGuiWorkspace({
        projectDir: fixture.projectDir,
        liveConfig,
        env: settings,
        processRole: 'scheduled-worker',
        ownerRecentContext: option,
        dailyClock,
        fetchImpl: async (_url, request) => {
          wire.push(request.body);
          return Response.json({
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: 'Synthetic morning answer' },
                finish_reason: 'stop'
              }
            ],
            usage: { prompt_tokens: 2, completion_tokens: 2, total_tokens: 4 }
          });
        }
      });
    await web.close();
    now += 60_000;
    const worker = await createWorker();
    try {
      await worker.sweepDaily();
    } finally {
      await worker.close();
    }
    const coldWorker = await createWorker();
    try {
      await coldWorker.sweepDaily();
    } finally {
      await coldWorker.close();
    }
    const coldWeb = await startWeb();
    const [occurrence] = (await coldWeb.daily()).items[0].history;
    assert.equal(occurrence.status, 'completed');
    const saved = await coldWeb.get(
      '/api/conversations/' +
        occurrence.conversationId +
        '/messages/' +
        occurrence.messageId +
        '/body'
    );
    assert.equal(saved.status, 200);
    assert.equal((await saved.json()).body.text, 'Synthetic morning answer');
    assert.equal(wire.length, 1, 'the fixture must actually exercise the scheduler once');
    assert.ok(wire[0].includes('合成早报'));
    assert.ok(wire.every((body) => !body.includes(referenceLabel)));
    assert.deepEqual(touches, []);
  }
);

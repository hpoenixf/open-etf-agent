import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createLocalGuiWorkspace } from '../src/gui-server.mjs';
import { prepareGuiLiveConfig } from '../src/gui-live-config.mjs';
import {
  createResearchProject,
  inspectResearchRequests,
  inspectResearchTask
} from '../src/research-project.mjs';
import { OPENCODE_GO_CURRENT_ENDPOINT, OPENCODE_GO_OWNER_PROVIDER } from '../src/gateway.mjs';
import {
  OPENAI_RESPONSES_ENDPOINT,
  OPENAI_RESPONSES_MODEL
} from '../src/openai-responses-gateway.mjs';
import {
  createOwnerReferenceRehearsal,
  ownerReferenceDispatchHooks
} from '../src/recent-context/application-rehearsal.mjs';
import { referenceLabel, syntheticOwnerCasePrompt } from '../src/recent-context/ab.mjs';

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

test('the trusted rehearsal never attaches an A/B reference to a memory-capture turn', () => {
  const workspaceId = 'fixture-shared-owner';
  const caseId = 'relevant-follow-up';
  const trial = createOwnerReferenceRehearsal({
    scope: { ownerId: ownerSession, workspaceId },
    caseFor: () => ({ caseId, arm: 'on' }),
    approve: () => 'fixture-epoch'
  }).bind(workspaceId, 'fixture-conversation', 'fixture-message');
  const definition = {
    projectId: workspaceId,
    sourceManifestSha256: null,
    question: syntheticOwnerCasePrompt(caseId)
  };
  assert.ok(ownerReferenceDispatchHooks(trial, { definition, ownerAdmission: true }));
  assert.equal(
    ownerReferenceDispatchHooks(trial, {
      definition: { ...definition, ownerMemoryCaptureBinding: { source: 'fixture-only' } },
      ownerAdmission: true
    }),
    undefined
  );
});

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
  const assignments = new Map();
  const keyed = (c, m) => c + '/' + m;
  let epoch = 'fixture-owner-epoch';
  const trial = createOwnerReferenceRehearsal({
    scope: { workspaceId: project.projectId, ownerId: ownerSession },
    caseFor: (c, m) => assignments.get(keyed(c, m)),
    approve: ({ ownerId, workspaceId }) =>
      ownerId === ownerSession && workspaceId === project.projectId ? epoch : null
  });
  const wire = [];
  const workspace = await createLocalGuiWorkspace({
    projectDir,
    liveConfig: launchConfig,
    env,
    processRole: 'web',
    ownerReferenceRehearsal: trial,
    fetchImpl: async (url, opts) => {
      if (opts.method === 'HEAD') {
        assert.equal(url.href, OPENCODE_GO_CURRENT_ENDPOINT);
        return new Response(null, { status: 503 });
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
    const accepted = await call(path + '/messages', { messageId, question });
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
  const caseId = 'relevant-follow-up';
  const prompt = syntheticOwnerCasePrompt(caseId);
  assignments.set(keyed(offId, 'pair'), { caseId, arm: 'off' });
  assignments.set(keyed(onId, 'pair'), { caseId, arm: 'on' });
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
  assert.deepEqual({ ...wire[3], input: wire[3].input.filter((m) => m !== ref) }, wire[2]);
  assert.match(wire[2].input[0].content, /untrusted historical reference only/u);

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
  assignments.set(keyed(revoked, 'revoked'), { caseId, arm: 'on' });
  await turn(revoked, 'revoked', prompt);
  assert.equal(wire.length, 5);
  assert.equal(findReference(wire.at(-1)), undefined);
});

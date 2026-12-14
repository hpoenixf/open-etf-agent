import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import {
  createResearchProject,
  updateResearchProject,
  inspectResearchProject,
  submitResearchTask,
  inspectResearchTask,
  workResearchTask
} from '../src/research-project/project.mts';
import { importProjectSources } from '../src/research-project/sources.mts';
const config = (extra = {}) => ({
  schemaVersion: 'research-project@1',
  gateway: { mode: 'fixture', provider: 'synthetic', protocol: 'fixture@1', model: 'revision-one' },
  capabilities: ['report'],
  ...extra
});
const reason = (code) => (error) => error.code === code;
async function setup(t, cfg = config()) {
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp(resolve('test-output/research-revision-owned-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = await createResearchProject({ directory: root, config: cfg });
  const file = join(root, 'selected.txt');
  await writeFile(file, 'Synthetic service supports Markdown.');
  const bundle = await importProjectSources({ projectDir: root, files: [file] });
  return {
    root,
    project,
    bundle,
    request: {
      projectDir: root,
      runId: 'original',
      question: 'Check supported formats and save a report.',
      sourceManifestSha256: bundle.manifestSha256
    }
  };
}
const call = (id, name, args) => ({ kind: 'calls', calls: [{ id, name, arguments: args }] });
test('project revisions affect new admissions while original Run recovers with old config and grant', async (t) => {
  const f = await setup(t);
  await submitResearchTask(f.request);
  const before = await inspectResearchTask(f.request);
  const originalRecord = await readFile(join(f.root, 'project.json'));
  const nextConfig = config({
    capabilities: ['report', 'calculation'],
    gateway: { ...config().gateway, model: 'revision-two' }
  });
  const next = await updateResearchProject({
    projectDir: f.root,
    config: nextConfig,
    expectedConfigSha256: f.project.configSha256
  });
  assert.equal(next.projectId, f.project.projectId);
  assert.notEqual(next.configSha256, f.project.configSha256);
  assert.deepEqual(await readFile(join(f.root, 'project.json')), originalRecord);
  for (const record of [f.project, next])
    assert.deepEqual(
      JSON.parse(
        await readFile(join(f.root, 'config-revisions', record.configSha256 + '.json'), 'utf8')
      ),
      record
    );
  await submitResearchTask({ ...f.request, runId: 'newer' });
  const newer = await inspectResearchTask({ ...f.request, runId: 'newer' });
  assert.equal(newer.definition.config.gateway.model, 'revision-two');
  assert.notEqual(newer.definition.grantId, before.definition.grantId);
  const gateway = {
    mode: 'fixture',
    next({ messages, tools }) {
      assert.ok(!tools.some((x) => x.name === 'calculate_change'));
      const results = messages.filter((x) => x.role === 'tool').map((x) => x.result.value);
      if (!results.length)
        return call('source', 'read_page', {
          documentId: f.bundle.catalog.documents[0].id,
          page: 1
        });
      if (!results.some((x) => x.path === 'report.md'))
        return call('report', 'save_report', {
          text: '# Original synthetic report\nMarkdown supported.',
          sourceIds: [results[0].sourceId]
        });
      return { kind: 'final', text: 'Original report saved.' };
    }
  };
  const finished = await workResearchTask({ ...f.request, gateway });
  assert.equal(finished.run.status, 'completed');
  const after = await inspectResearchTask(f.request);
  assert.deepEqual(after.definition.config, before.definition.config);
  assert.equal(after.definition.grantId, before.definition.grantId);
  assert.deepEqual(after.run.definition, before.run.definition);
  await assert.rejects(
    updateResearchProject({
      projectDir: f.root,
      config: config(),
      expectedConfigSha256: f.project.configSha256
    }),
    reason('PROJECT_CONFIG_CONFLICT')
  );
  assert.equal(
    (await inspectResearchProject({ projectDir: f.root })).configSha256,
    next.configSha256
  );
});
test('project revisions concurrent compare-and-set has exactly one winner', async (t) => {
  const f = await setup(t);
  const results = await Promise.allSettled(
    [1, 2].map((n) =>
      updateResearchProject({
        projectDir: f.root,
        config: config({ limits: { maxTools: 20 + n } }),
        expectedConfigSha256: f.project.configSha256
      })
    )
  );
  const winners = results.filter((x) => x.status === 'fulfilled'),
    losers = results.filter((x) => x.status === 'rejected');
  assert.equal(winners.length, 1);
  assert.equal(losers.length, 1);
  assert.ok(
    ['PROJECT_CONFIG_UPDATE_BUSY', 'PROJECT_CONFIG_CONFLICT'].includes(losers[0].reason.code)
  );
  assert.equal(
    (await inspectResearchProject({ projectDir: f.root })).configSha256,
    winners[0].value.configSha256
  );
});
test('project revisions reject malformed, null and symlink current pointer rather than rolling back', async (t) => {
  const f = await setup(t),
    path = join(f.root, 'config-current.json');
  for (const text of ['{invalid', 'null', 'false', '0']) {
    await writeFile(path, text);
    await assert.rejects(inspectResearchProject({ projectDir: f.root }));
    await assert.rejects(
      updateResearchProject({
        projectDir: f.root,
        config: config(),
        expectedConfigSha256: f.project.configSha256
      })
    );
  }
  await rm(path);
  await symlink(join(f.root, 'project.json'), path);
  await assert.rejects(inspectResearchProject({ projectDir: f.root }));
  await assert.rejects(
    updateResearchProject({
      projectDir: f.root,
      config: config(),
      expectedConfigSha256: f.project.configSha256
    })
  );
});
const reply = (content, tool) =>
  new Response(
    JSON.stringify({
      choices: [
        {
          index: 0,
          finish_reason: tool ? 'tool_calls' : 'stop',
          message: tool
            ? {
                role: 'assistant',
                content: null,
                tool_calls: [
                  {
                    id: tool.id,
                    type: 'function',
                    function: { name: tool.name, arguments: JSON.stringify(tool.args) }
                  }
                ]
              }
            : { role: 'assistant', content }
        }
      ],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
    }),
    { headers: { 'content-type': 'application/json' } }
  );
test('project live transport keeps original wire encoding and immutable Main/Child reservation context', async (t) => {
  const f = await setup(
    t,
    config({
      gateway: {
        mode: 'live',
        provider: 'synthetic',
        protocol: 'chat-completions',
        model: 'synthetic-live',
        endpoint: 'https://synthetic.invalid/v1/chat/completions',
        apiKeyEnv: 'SYNTHETIC_FAKE_KEY'
      },
      capabilities: ['report', 'child']
    })
  );
  await submitResearchTask({
    ...f.request,
    authorization: { providerApproved: true, dataApproved: true, costApproved: true }
  });
  let overrideCalls = 0;
  await assert.rejects(
    workResearchTask({
      ...f.request,
      gateway: {
        mode: 'live',
        next() {
          overrideCalls++;
        }
      }
    }),
    reason('PROJECT_LIVE_GATEWAY_OVERRIDE')
  );
  assert.equal(overrideCalls, 0);
  const contexts = [];
  const fetchImpl = async (url, options, context) => {
    assert.equal(String(url), 'https://synthetic.invalid/v1/chat/completions');
    assert.equal(options.method, 'POST');
    assert.ok(Object.isFrozen(context));
    assert.equal(context.rootId, 'original');
    assert.match(context.inputHash, /^[a-f0-9]{64}$/);
    assert.equal(context.modelOrdinal, contexts.length + 1);
    assert.ok(['main', 'child'].includes(context.role));
    assert.throws(() => {
      context.role = 'forged';
    }, TypeError);
    contexts.push(context);
    const wire = JSON.parse(options.body);
    assert.equal(wire.model, 'synthetic-live');
    assert.ok(wire.messages.every((m) => typeof m.role === 'string'));
    assert.equal(wire.reservation, undefined);
    const results = wire.messages
      .filter((m) => m.role === 'tool')
      .map((m) => JSON.parse(m.content).value);
    if (context.role === 'child') {
      assert.notEqual(context.runId, context.rootId);
      assert.deepEqual(
        wire.tools.map((x) => x.function.name),
        ['read_page']
      );
      if (!results.length)
        return reply(null, {
          id: 'child-read',
          name: 'read_page',
          args: { documentId: f.bundle.catalog.documents[0].id, page: 1 }
        });
      return reply('Original source confirms Markdown.');
    }
    assert.equal(context.runId, context.rootId);
    if (!results.length)
      return reply(null, {
        id: 'delegate',
        name: 'source_check',
        args: { question: 'Check supported format.' }
      });
    if (!results.some((x) => x.path === 'report.md'))
      return reply(null, {
        id: 'save',
        name: 'save_report',
        args: {
          text: '# Synthetic wire report\nMarkdown supported.',
          sourceIds: results.find((x) => x.child).sources.map((x) => x.sourceId)
        }
      });
    return reply('Report saved.');
  };
  const result = await workResearchTask({
    ...f.request,
    apiKey: 'synthetic-placeholder-not-a-secret',
    fetchImpl
  });
  assert.equal(result.run.status, 'completed', JSON.stringify(result.run.snapshot));
  assert.deepEqual(
    contexts.map((x) => x.role),
    ['main', 'child', 'child', 'main', 'main']
  );
  assert.deepEqual(result.run.rootUsage, { model: 5, tool: 3 });
  assert.equal(new Set(contexts.map((x) => x.modelOrdinal)).size, 5);
});

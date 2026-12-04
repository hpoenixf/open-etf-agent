import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { startLocalGui } from '../src/gui-server.mjs';
import { inspectResearchTask } from '../src/research-project.mjs';
import { openResearchTemplates } from '../src/research-templates.mjs';

async function setting(t) {
  await mkdir('test-output', { recursive: true });
  const projectDir = await mkdtemp(resolve('test-output/research-templates-'));
  const gui = await startLocalGui({ projectDir });
  t.after(async () => { await gui.close(); await rm(projectDir, { recursive: true, force: true }); });
  const get = path => fetch(gui.origin + path);
  const post = (path, input) => fetch(gui.origin + path, { method: 'POST', headers: { origin: gui.origin, 'content-type': 'application/json' }, body: JSON.stringify(input) });
  return { projectDir, gui, get, post };
}
async function json(response, status = 200) { assert.equal(response.status, status); return response.json(); }
async function completed(f, conversationId) {
  for (let index = 0; index < 100; index++) {
    const detail = await json(await f.get('/api/conversations/' + conversationId));
    const message = detail.messages[0];
    if (message?.status === 'completed') return message;
    if (message?.status === 'failed') assert.fail(JSON.stringify(message));
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.fail('Offline research did not finish');
}

test('one normal flow: template lifecycle, pinned preview, ordinary Run and unchanged old question after edit', async t => {
  const f = await setting(t);
  assert.equal((await f.get('/research-templates')).status, 200);
  assert.equal((await f.get('/research-templates.mjs')).status, 200);
  const seeded = await json(await f.post('/api/research-templates/examples', {}));
  assert.equal(seeded.items.length, 2);
  const original = seeded.items.find(item => item.id === 'etf-comparison').record;
  const preview = await json(await f.post('/api/research-templates/etf-comparison/preview', { revision: 1, parameters: { symbols: 'Alpha ETF 与 Beta ETF（本轮合成）' } }));
  assert.match(preview.question, /Alpha ETF 与 Beta ETF（本轮合成）/);
  assert.doesNotMatch(preview.question, /{{/);
  assert.equal((await readdir(resolve(f.projectDir, 'tasks'))).length, 0);
  const workspace = await json(await f.get('/api/workspace'));
  const conversation = await json(await f.post('/api/conversations', {}), 201);
  const admitted = await json(await f.post('/api/conversations/' + conversation.id + '/messages', {
    messageId: 'template-normal', question: preview.question, templatePreview: preview.sha256, sourceId: workspace.sources[0].id,
  }), 202);
  const answer = await completed(f, conversation.id);
  assert.equal(answer.runId, admitted.runId); assert.ok(answer.output.report.text);
  const before = await inspectResearchTask({ projectDir: f.projectDir, runId: admitted.runId });
  assert.equal(answer.question, preview.question);
  assert.ok(before.definition.question.includes(JSON.stringify(preview.question)));
  assert.equal(before.definition.schedule, undefined);
  const updated = await json(await f.post('/api/research-templates/etf-comparison', { expectedRevision: 1, template: { ...original.template, request: original.template.request + '\n补充检查基金规模。' } }));
  assert.equal(updated.revision, 2);
  const after = await inspectResearchTask({ projectDir: f.projectDir, runId: admitted.runId });
  assert.deepEqual(after.definition, before.definition);
  const old = await json(await f.get('/api/research-templates/etf-comparison?revision=1'));
  assert.equal(old.sha256, original.sha256);
  const history = await json(await f.get('/api/research-templates/etf-comparison/history'));
  assert.deepEqual(history.items.map(record => record.revision), [1, 2]);
  const copy = await json(await f.post('/api/research-templates/etf-comparison/copy', { newId: 'comparison-copy', name: 'ETF 对比副本', revision: 1 }), 201);
  assert.equal(copy.revision, 1); assert.equal(copy.template.request, original.template.request);
  const exported = await json(await f.get('/api/research-templates/etf-comparison/export?revision=1'));
  const imported = await json(await f.post('/api/research-templates/import', { id: 'comparison-import', document: exported }), 201);
  assert.deepEqual(imported.template, original.template);
  const disabled = await json(await f.post('/api/research-templates/comparison-copy/enabled', { expectedRevision: 1, enabled: false }));
  assert.equal(disabled.template.enabled, false);
  const cold = await openResearchTemplates({ projectDir: f.projectDir });
  assert.equal((await cold.read('etf-comparison', 1)).sha256, original.sha256);
  assert.equal((await cold.list()).length, 4);
});

test('one critical boundary: a disabled template cannot admit a previously previewed Run', async t => {
  const f = await setting(t);
  await json(await f.post('/api/research-templates/examples', {}));
  const preview = await json(await f.post('/api/research-templates/earnings-review/preview', { revision: 1, parameters: {} }));
  await json(await f.post('/api/research-templates/earnings-review/enabled', { expectedRevision: 1, enabled: false }));
  const workspace = await json(await f.get('/api/workspace'));
  const conversation = await json(await f.post('/api/conversations', {}), 201);
  const rejected = await json(await f.post('/api/conversations/' + conversation.id + '/messages', {
    messageId: 'must-not-run', question: preview.question, templatePreview: preview.sha256, sourceId: workspace.sources[0].id,
  }), 409);
  assert.equal(rejected.error, 'TEMPLATE_DISABLED');
  assert.deepEqual((await json(await f.get('/api/conversations/' + conversation.id))).messages, []);
  assert.equal((await readdir(resolve(f.projectDir, 'tasks'))).length, 0);
});

test('template result link reopens the exact saved turn after a newer conversation', async t => {
  const f = await setting(t);
  await json(await f.post('/api/research-templates/examples', {}));
  const preview = await json(await f.post('/api/research-templates/etf-comparison/preview', {
    revision: 1, parameters: { symbols: 'exact-link-check' },
  }));
  const workspace = await json(await f.get('/api/workspace'));
  const html = await (await f.get('/research-templates')).text();
  assert.match(html, /<a id="run-link">/);
  const js = await (await f.get('/research-templates.mjs')).text();
  const startListeners = js.indexOf("\n$('search').addEventListener");
  assert.ok(startListeners > 0);
  const els = new Map();
  const el = name => {
    if (!els.has(name)) els.set(name, { dataset: {}, removeAttribute(key) { delete this[key]; } });
    return els.get(name);
  };
  el('source').value = workspace.sources[0].id;
  let firstConversation;
  const client = runInNewContext(js.slice(0, startListeners) + '\n({state, submit, clearPreview})', {
    document: { getElementById: el },
    crypto: { randomUUID: () => 'b9676385-7037-4430-8920-21e992710780' },
    fetch: async (path, options) => {
      if (options?.method !== 'POST') return f.get(path);
      const res = await f.post(path, JSON.parse(options.body));
      if (path === '/api/conversations') firstConversation = (await res.clone().json()).id;
      return res;
    },
    setTimeout,
  });
  client.state.workspace = workspace;
  client.state.preview = preview;
  await client.submit();
  const saved = await completed(f, firstConversation);
  const newer = await json(await f.post('/api/conversations', {}), 201);
  assert.notEqual(newer.id, firstConversation);
  const list = await json(await f.get('/api/research-results?query=exact-link-check&searchIn=title&status=completed'));
  assert.deepEqual(list.items.map(row => row.runId), [saved.runId]);
  const read = await json(await f.get('/api/research-results/' + saved.runId));
  assert.equal(read.reportSha256.length, 64);
  assert.equal(el('run-link').href, '/#' + read.conversationId + '~' + read.messageId);
  assert.equal(read.conversationId, firstConversation);
  assert.equal(read.messageId, saved.id);
  client.clearPreview();
  assert.equal(el('run-link').href, undefined);
  assert.equal(el('run-result').hidden, true);
});

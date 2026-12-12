import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  createLocalGuiWorkspace,
  startLocalGui,
  startLocalScheduledWorker
} from '../src/gui-server.mjs';
import { prepareGuiLiveConfig } from '../src/gui-live-config.mjs';

const liveConfig = {
  gateway: {
    provider: 'opencode-go-owner',
    endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
    model: 'synthetic-go-model',
    apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
  },
  limits: { model: 4 },
  connectivity: { web: true }
};
const env = { ETF_GUI_PROVIDER_KEY: 'fixture-placeholder' };
const fixture = JSON.parse(await readFile(new URL('../fixtures/local-pdf.json', import.meta.url)));
const pdf = (name) => Buffer.from(fixture.documents[name].base64, 'base64');
const response = (message, finish_reason) =>
  Response.json({ choices: [{ message: { role: 'assistant', ...message }, finish_reason }] });
const call = (name, args) =>
  response(
    {
      tool_calls: [
        { type: 'function', id: name, function: { name, arguments: JSON.stringify(args) } }
      ]
    },
    'tool_calls'
  );
const final = (content) => response({ content }, 'stop');

const ownProvider = {
  gateway: {
    provider: 'custom-approved',
    endpoint: 'https://models.example.invalid/v1/chat/completions',
    model: 'deterministic-pdf',
    apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
  },
  limits: { model: 3 }
};
const ownProviderPdf = { ...ownProvider, pdfEvidence: 'source-bound@1' };

async function launch(t, config = liveConfig) {
  await mkdir('test-output', { recursive: true });
  const projectDir = await mkdtemp(resolve('test-output/owner-pdf-'));
  const instances = [];
  t.after(async () => {
    try {
      for (const gui of instances) await gui.close();
    } finally {
      await rm(projectDir, { recursive: true, force: true });
    }
  });
  const localPdf = config?.pdfEvidence === 'source-bound@1';
  const sent = [];
  const fetchImpl = async (_url, options) => {
    assert.equal(String(_url), config.gateway.endpoint);
    const body = JSON.parse(options.body);
    assert.equal(body.model, config.gateway.model);
    sent.push(body);
    const tools = body.tools.map((x) => x.function.name),
      results = body.messages
        .filter((x) => x.role === 'tool')
        .map((x) => JSON.parse(x.content).value);
    if (!tools.includes('read_pdf_page')) {
      if (!localPdf) assert.ok(tools.includes('public_web_read'));
      return final('普通回答');
    }
    assert.ok(tools.includes('save_report'));
    assert.ok(!tools.includes('public_web_read'));
    if (localPdf) {
      assert.ok(
        tools.every((tool) =>
          ['read_result', 'read_pdf_page', 'read_pdf_cell', 'save_report'].includes(tool)
        )
      );
    }
    if (results.length === 0) return call('read_pdf_page', { page: 1 });
    if (results.length === 1) {
      assert.ok(results[0].sourceId && results[0].text.trim());
      return call('save_report', {
        text: '# PDF 证据\n\n' + results[0].text.trim() + ' [1]',
        sourceIds: [results[0].sourceId]
      });
    }
    return final('已读取附件并保存报告。');
  };
  async function start() {
    const gui = await startLocalGui({
      projectDir,
      liveConfig: config ?? undefined,
      env,
      fetchImpl
    });
    instances.push(gui);
    const get = (path) => fetch(gui.origin + path);
    const post = (path, body) =>
      fetch(gui.origin + path, {
        method: 'POST',
        headers: { origin: gui.origin, 'content-type': 'application/json' },
        body: JSON.stringify(body)
      });
    const upload = (path, bytes, name = '基金附件.pdf', headers = {}) =>
      fetch(gui.origin + path + '/' + 'pdf', {
        method: 'POST',
        headers: {
          origin: gui.origin,
          'content-type': 'application/pdf',
          'x-pdf-name': encodeURIComponent(name),
          ...headers
        },
        body: bytes
      });
    return { ...gui, get, post, upload };
  }
  return { start, sent };
}
async function settled(gui, path, msg) {
  for (let i = 0; i < 160; i++) {
    const state = await gui.get(path).then((r) => r.json());
    const turn = state.messages.find((x) => x.id === msg);
    // A terminal record can be visible before the worker slot is released.
    if ((turn?.status === 'completed' || turn?.status === 'failed') && turn.working === false)
      return turn;
    await delay(25);
  }
  throw Error('Timed out waiting for terminal status and worker release: ' + msg);
}
test('owner PDF upload binds one conversation, uses original page evidence and survives restart; ordinary mode retains web', async (t) => {
  const { start, sent } = await launch(t),
    gui = await start();
  const path =
    '/api/conversations/' + (await gui.post('/api/conversations', {}).then((r) => r.json())).id;
  const other =
    '/api/conversations/' + (await gui.post('/api/conversations', {}).then((r) => r.json())).id;
  assert.equal(
    (await gui.upload(path, pdf('text'), 'source.pdf', { origin: 'https://wrong.example' })).status,
    403
  );
  assert.equal(
    (await gui.upload(path, pdf('text'), 'source.pdf', { 'content-type': 'application/json' }))
      .status,
    415
  );
  for (const [bytes, name, status, code] of [
    [Buffer.from('no PDF'), 'invalid.pdf', 422, 'PDF_INVALID_FORMAT'],
    [pdf('blank'), 'blank.pdf', 422, 'PDF_NO_TEXT_LAYER'],
    [pdf('encrypted'), 'encrypted.pdf', 422, 'PDF_ENCRYPTED'],
    [pdf('too-many-pages'), 'big.pdf', 413, 'PDF_LIMIT_PAGES'],
    [Buffer.alloc(1048577), 'large.pdf', 413, 'INPUT_TOO_LARGE'],
    [pdf('text'), '../unsafe.pdf', 422, 'PROJECT_SOURCE_INVALID_INPUT']
  ]) {
    const r = await gui.upload(path, bytes, name);
    assert.equal(r.status, status);
    assert.equal((await r.json()).error, code);
  }
  const r = await gui.upload(path, pdf('text'));
  assert.equal(r.status, 201);
  const a = await r.json();
  assert.match(a.id, /^[a-f0-9]{64}$/);
  assert.equal(a.name, '基金附件.pdf');
  assert.deepEqual(await gui.upload(path, pdf('text')).then((r) => r.json()), a);
  assert.equal(sent.length, 0);
  const earlier = { messageId: 'before-pdf', question: 'PLAIN_BEFORE_PDF_SENTINEL' };
  assert.equal((await gui.post(path + '/messages', earlier)).status, 202);
  assert.equal((await settled(gui, path, earlier.messageId)).status, 'completed');
  const input = {
    messageId: 'pdf-turn',
    question: 'PDF_TURN_ONLY_SENTINEL 附件里写了什么？',
    attachmentId: a.id
  };
  const rejected = await gui.post(other + '/messages', input);
  const refusal = await rejected.json();
  assert.equal(rejected.status, 400, JSON.stringify(refusal));
  assert.equal(refusal.error, 'GUI_PDF_ATTACHMENT_UNKNOWN');
  assert.equal((await gui.post(path + '/messages', input)).status, 202);
  const m = await settled(gui, path, input.messageId);
  assert.equal(m.status, 'completed', JSON.stringify(m));
  assert.deepEqual(m.attachment, a);
  assert.equal(m.output.sources.length, 1);
  assert.equal(m.output.sources[0].pdfPage, 1);
  assert.ok(m.output.report.text.includes(m.output.sources[0].text.trim()));
  assert.equal((await gui.get(path + '/messages/pdf-turn/report.md')).status, 200);
  assert.equal(sent.length, 4);
  assert.ok(sent.slice(1).every((request) => !JSON.stringify(request).includes(earlier.question)));
  await gui.close();
  const cold = await start();
  assert.deepEqual(await settled(cold, path, input.messageId), m);
  assert.equal((await cold.post(path + '/messages', input)).status, 202);
  assert.equal(
    (await cold.post(path + '/messages', { ...input, attachmentId: undefined })).status,
    409
  );
  assert.equal(sent.length, 4);
  const plain = { messageId: 'plain-turn', question: '普通问题' };
  assert.equal((await cold.post(path + '/messages', plain)).status, 202);
  assert.equal((await settled(cold, path, plain.messageId)).output.answer, '普通回答');
  assert.equal(sent.length, 5);
  const ordinaryWire = JSON.stringify(sent.at(-1));
  for (const privateText of [
    earlier.question,
    input.question,
    m.output.sources[0].text.trim(),
    '已读取附件并保存报告。',
    a.name
  ]) {
    assert.ok(
      !ordinaryWire.includes(privateText),
      'the ordinary model packet must not carry pre-PDF or PDF data'
    );
  }
  const after = { messageId: 'after-plain-turn', question: '继续刚刚的普通问题' };
  assert.equal((await cold.post(path + '/messages', after)).status, 202);
  assert.equal((await settled(cold, path, after.messageId)).status, 'completed');
  assert.equal(sent.length, 6);
  const followupWire = JSON.stringify(sent.at(-1));
  assert.ok(followupWire.includes(plain.question));
  for (const privateText of [
    earlier.question,
    input.question,
    m.output.sources[0].text.trim(),
    '已读取附件并保存报告。',
    a.name
  ]) {
    assert.ok(
      !followupWire.includes(privateText),
      'post-PDF follow-ups must not cross the attachment boundary'
    );
  }
});

for (const [role, config] of [
  ['Go owner', liveConfig],
  ['own provider', ownProviderPdf]
]) {
  test(
    `mobile browser can attach and cite a PDF with ${role}, then reopen the conversation`,
    { skip: !process.env.GUI_PDF_PLAYWRIGHT },
    async (t) => {
      const { chromium } = await import(process.env.GUI_PDF_PLAYWRIGHT);
      const { start, sent } = await launch(t, config);
      const gui = await start();
      const browser = await chromium.launch({
        executablePath: process.env.GUI_PDF_CHROMIUM || '/usr/bin/chromium',
        headless: true
      });
      t.after(() => browser.close());
      const page = await browser.newPage({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true
      });
      page.setDefaultTimeout(8000);
      await page.goto(gui.origin);
      await page.locator('#pdf-toggle').click();
      await page.locator('#pdf-file').setInputFiles({
        name: '手机附件.pdf',
        mimeType: 'application/pdf',
        buffer: pdf('text')
      });
      await page.locator('#question').fill('附件里写了什么？');
      if (role === 'own provider') {
        const refused = page.waitForEvent('dialog');
        const attempt = page.locator('#send').click();
        const dialog = await refused;
        assert.match(dialog.message(), /所附 PDF 的文本摘录/);
        await dialog.dismiss();
        await attempt;
        assert.equal(sent.length, 0);
        page.once('dialog', (accepted) => accepted.accept());
      }
      await page.locator('#send').click();
      await page.getByText('PDF：手机附件.pdf · 3 页').waitFor();
      const evidence = page.getByRole('button', { name: 'PDF 第 1 页 [1]', exact: true }).first();
      await evidence.click();
      await page.getByRole('dialog').waitFor();
      const originalExcerpt = await page.locator('#mobile-evidence pre').innerText();
      assert.ok(originalExcerpt.trim());
      assert.match(await page.locator('#mobile-evidence h3').innerText(), /PDF 第 1 页/);
      await page.locator('#close-evidence').click();
      const hash = new URL(page.url()).hash;
      await gui.close();
      const reopened = await start();
      await page.goto(reopened.origin + '/' + hash);
      await page.getByText('PDF：手机附件.pdf · 3 页').waitFor();
      await page.getByRole('button', { name: 'PDF 第 1 页 [1]', exact: true }).first().click();
      assert.equal(await page.locator('#mobile-evidence pre').innerText(), originalExcerpt);
      assert.equal(sent.length, 3);
    }
  );
}

test('own-provider PDF is opt-in and cannot activate the hosted composition or scheduled worker', async (t) => {
  for (const config of [
    { ...ownProvider, pdfEvidence: true },
    { ...ownProvider, pdfEvidence: 'anything@1' },
    { ...ownProviderPdf, connectivity: { web: true } },
    { ...ownProviderPdf, openAIBackup: {} },
    { ...ownProviderPdf, geminiFreeBackup: {} },
    { ...ownProviderPdf, goMimoFallback: 'exact-go-model-not-found@1' },
    { ...liveConfig, pdfEvidence: 'source-bound@1' }
  ]) {
    assert.throws(() => prepareGuiLiveConfig(config, env), {
      code: 'GUI_PDF_EVIDENCE_CONFIG_INVALID'
    });
  }
  const options = { liveConfig: ownProviderPdf, env, projectDir: 'unused-pdf-project' };
  await assert.rejects(createLocalGuiWorkspace(options), {
    message: 'GUI_PDF_EVIDENCE_LOCAL_ONLY'
  });
  await assert.rejects(startLocalScheduledWorker(options), {
    message: 'GUI_PDF_EVIDENCE_LOCAL_ONLY'
  });
  await assert.rejects(startLocalGui({ ...options, processRole: 'web' }), {
    message: 'GUI_PDF_EVIDENCE_LOCAL_ONLY'
  });
  for (const config of [ownProvider, null]) {
    const fixture = await launch(t, config);
    const gui = await fixture.start();
    const workspace = await gui.get('/api/workspace').then((r) => r.json());
    assert.ok(!workspace.capabilities.includes('pdf-attachment'));
    const { id } = await gui.post('/api/conversations', {}).then((r) => r.json());
    assert.equal((await gui.upload('/api/conversations/' + id, pdf('text'))).status, 404);
    assert.equal(fixture.sent.length, 0);
  }
});

test('one non-Go adapter reads and cites an approved PDF; closing and reopening does not dispatch', async (t) => {
  const { start, sent } = await launch(t, ownProviderPdf);
  const gui = await start();
  const workspace = await gui.get('/api/workspace').then((r) => r.json());
  assert.equal(workspace.mode, 'live-research');
  assert.equal(workspace.liveNotice.freeform, undefined);
  assert.ok(workspace.capabilities.includes('pdf-attachment'));
  for (const cap of ['deep-research', 'daily-watch', 'owner-memory', 'financial-chart-skill']) {
    assert.ok(!workspace.capabilities.includes(cap));
  }
  const open = async () =>
    '/api/conversations/' + (await gui.post('/api/conversations', {}).then((r) => r.json())).id;
  const path = await open(),
    other = await open();
  assert.equal(
    (await gui.upload(path, pdf('text'), 'source.pdf', { origin: 'https://wrong.example' })).status,
    403
  );
  const uploaded = await gui.upload(path, pdf('text'), 'source.pdf');
  assert.equal(uploaded.status, 201);
  const attachment = await uploaded.json();
  const input = {
    messageId: 'own-pdf',
    question: 'What is on page 1?',
    attachmentId: attachment.id
  };
  const post = (base, fields) => gui.post(base + '/messages', fields);
  const blocked = await post(path, input);
  assert.equal(blocked.status, 400);
  assert.equal((await blocked.json()).error, 'GUI_LIVE_APPROVAL_REQUIRED');
  const approved = { ...input, approveLive: true };
  for (const fields of [
    { ...approved, researchDepth: 'deep' },
    { ...approved, sourceId: workspace.sources[0].id },
    { ...approved, attachmentId: undefined },
    { ...approved, attachmentId: undefined, sourceId: attachment.id }
  ]) {
    assert.equal((await post(path, fields)).status, 400);
  }
  const wrongConversation = await post(other, approved);
  assert.equal(wrongConversation.status, 400);
  assert.equal((await wrongConversation.json()).error, 'GUI_PDF_ATTACHMENT_UNKNOWN');
  assert.equal(sent.length, 0);
  const accepted = await post(path, approved);
  assert.equal(accepted.status, 202, await accepted.clone().text());
  const turn = await settled(gui, path, input.messageId);
  assert.equal(turn.status, 'completed', JSON.stringify(turn));
  assert.deepEqual(turn.attachment, attachment);
  const [citation] = turn.output.sources;
  assert.equal(turn.output.sources.length, 1);
  assert.equal(citation.pdfPage, 1);
  assert.match(citation.sha256, /^[0-9a-f]{64}$/);
  assert.match(turn.output.report.text, /\[1\]/);
  assert.ok(turn.output.report.text.includes(citation.text.trim()));
  const reportPath = path + '/messages/' + input.messageId + '/report.md';
  assert.equal(await gui.get(reportPath).then((r) => r.text()), turn.output.report.text);
  assert.equal(sent.length, 3);
  await gui.close();
  const restarted = await start();
  assert.deepEqual(await settled(restarted, path, input.messageId), turn);
  assert.equal(await restarted.get(reportPath).then((r) => r.text()), turn.output.report.text);
  assert.equal((await restarted.post(path + '/messages', approved)).status, 202);
  assert.equal(sent.length, 3);
});

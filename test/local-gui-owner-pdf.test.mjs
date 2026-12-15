import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  createLocalGuiWorkspace,
  startLocalGui,
  startLocalScheduledWorker
} from '../src/gui-host/server.mts';
import { prepareGuiLiveConfig } from '../src/gui-host/live-config.mts';
import { loadProjectSources } from '../src/research-project/sources.mts';
import { inspectResearchCapacity } from '../src/research-project/project.mts';
import { createHash } from 'node:crypto';
import { acceptanceDiagnostic, observed } from './fixtures/paid-acceptance-diagnostics.mjs';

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
const env = {
  ETF_GUI_PROVIDER_KEY: 'fixture-placeholder',
  ETF_OPENAI_API_KEY: 'responses-fixture-placeholder'
};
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

const bringYourOwn = {
  gateway: {
    provider: 'fixture-compatible-adapter',
    endpoint: 'https://adapter.example.invalid/v1/chat/completions',
    model: 'fixture-model',
    apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
  },
  limits: { model: 4 }
};
const localPdf = { ...bringYourOwn, pdfEvidence: 'source-bound@1' };
const responsesPdf = {
  ...localPdf,
  gateway: {
    protocol: 'responses',
    provider: 'openai-direct',
    endpoint: 'https://api.openai.com/v1/responses',
    model: 'gpt-6.1-terra',
    apiKeyEnv: 'ETF_OPENAI_API_KEY',
    maxOutputTokens: 1024
  }
};

function nativeReply(output) {
  return Response.json({
    object: 'response',
    model: responsesPdf.gateway.model,
    status: 'completed',
    output,
    usage: { input_tokens: 500, output_tokens: 30, total_tokens: 530 }
  });
}
function nativeCall(name, args) {
  return nativeReply([
    { type: 'reasoning', id: 'rs_' + name, summary: [], encrypted_content: 'opaque_' + name },
    {
      type: 'function_call',
      call_id: 'call_' + name,
      name,
      arguments: JSON.stringify(args),
      status: 'completed'
    }
  ]);
}
const nativeFinal = (text) =>
  nativeReply([
    {
      type: 'message',
      role: 'assistant',
      status: 'completed',
      content: [{ type: 'output_text', text }]
    }
  ]);
const createPath = async (gui) =>
  '/api/conversations/' + (await gui.post('/api/conversations', {}).then((r) => r.json())).id;

async function launch(t, config = liveConfig, refusal, transportWitness) {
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
  const sent = [];
  const native = config === responsesPdf;
  const sendCall = native ? nativeCall : call,
    sendFinal = native ? nativeFinal : final;
  const fetchImpl = async (_url, options, reservation) => {
    transportWitness?.(performance.now());
    assert.equal(String(_url), config.gateway.endpoint);
    const body = JSON.parse(options.body);
    assert.equal(body.model, config.gateway.model);
    if (native) {
      assert.equal(options.headers.authorization, 'Bearer ' + env.ETF_OPENAI_API_KEY);
      assert.equal(options.redirect, 'error');
      assert.equal(body.max_output_tokens, config.gateway.maxOutputTokens);
      assert.equal(body.stream, false);
      assert.equal(body.store, false);
      assert.ok(!('messages' in body));
      assert.ok(
        body.tools.every(
          (tool) => tool.type === 'function' && tool.parameters && tool.strict === false
        )
      );
      assert.equal(reservation.role, 'main');
      assert.equal(reservation.rootId, reservation.runId);
      assert.match(reservation.inputHash, /^[a-f0-9]{64}$/);
      const outputs = body.input.filter((i) => i.type === 'function_call_output');
      assert.equal(reservation.modelOrdinal, outputs.length + 1);
      assert.deepEqual(
        body.input.filter((i) => i.type === 'reasoning').map((i) => i.encrypted_content),
        outputs.map((i) => i.call_id.replace(/^call_/, 'opaque_'))
      );
      assert.deepEqual(
        body.input.filter((i) => i.type === 'function_call').map((i) => i.call_id),
        outputs.map((i) => i.call_id)
      );
    }
    sent.push(body);
    if (refusal === 'transport-unknown') throw new TypeError('synthetic lost provider response');
    if (refusal) return new Response('upstream-private-detail', { status: refusal });
    const tools = body.tools.map((x) => (native ? x.name : x.function.name)),
      results = native
        ? body.input
            .filter((x) => x.type === 'function_call_output')
            .map((x) => JSON.parse(x.output).value)
        : body.messages.filter((x) => x.role === 'tool').map((x) => JSON.parse(x.content).value);
    if (!tools.includes('read_pdf_page')) {
      if (config.pdfEvidence) {
        assert.ok(tools.includes('read_page'));
        assert.ok(!tools.includes('public_web_read'));
        if (!results.length) {
          const source = await readFile(new URL('../src/gui/etf-fees.md', import.meta.url));
          return sendCall('read_page', {
            documentId: 'text:' + createHash('sha256').update(source).digest('hex'),
            page: 1
          });
        }
      } else {
        assert.ok(tools.includes('public_web_read'));
        return sendFinal('普通回答');
      }
    }
    assert.ok(tools.includes('save_report'));
    assert.ok(!tools.includes('public_web_read'));
    if (results.length === 0)
      return sendCall('read_pdf_page', { page: config.pdfEvidence ? 3 : 1 });
    if (results.length === 1) {
      assert.ok(results[0].sourceId && results[0].text.trim());
      return sendCall('save_report', {
        text: '# PDF 证据\n\n' + results[0].text.trim() + ' [1]',
        sourceIds: [results[0].sourceId]
      });
    }
    return sendFinal('已读取附件并保存报告。');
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
  return { start, sent, projectDir };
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

for (const [config, pageNumber] of [
  [liveConfig, 1],
  [localPdf, 3],
  [responsesPdf, 3]
])
  test(
    'mobile PDF confirmation, citation and cold reopen: ' + config.gateway.provider,
    { skip: !process.env.GUI_PDF_PLAYWRIGHT },
    async (t) => {
      const { chromium } = await import(process.env.GUI_PDF_PLAYWRIGHT);
      const { start, sent } = await launch(t, config),
        gui = await start();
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
      page.setDefaultTimeout(10000);
      await page.goto(gui.origin);
      await page.locator('#pdf-toggle').click();
      const attach = page.locator('#pdf-file');
      await attach.waitFor();
      await attach.setInputFiles({
        name: '手机附件.pdf',
        mimeType: 'application/pdf',
        buffer: pdf('text')
      });
      await page.locator('#question').fill('附件里写了什么？');
      if (config.pdfEvidence) {
        const dialog = page.waitForEvent('dialog');
        const attempt = page.locator('#send').click();
        const confirmation = await dialog;
        assert.match(confirmation.message(), /所附 PDF 的文本摘录/);
        await confirmation.dismiss();
        await attempt;
        assert.equal(sent.length, 0);
        assert.deepEqual((await gui.get('/api/workspace').then((r) => r.json())).conversations, []);
        page.once('dialog', (d) => d.accept());
      }
      await page.locator('#send').click();
      await page.getByText('PDF：手机附件.pdf · 3 页').waitFor();
      const citation = 'PDF 第 ' + pageNumber + ' 页';
      const evidence = page.getByRole('button', { name: citation + ' [1]', exact: true }).first();
      await evidence.click();
      await page.getByRole('dialog').waitFor();
      const excerpt = await page.locator('#mobile-evidence pre').innerText();
      assert.match(excerpt, pageNumber === 1 ? /Edition A/ : /Physical page three/);
      assert.ok((await page.locator('#mobile-evidence h3').innerText()).includes(citation));
      await page.locator('#close-evidence').click();
      const anchor = new URL(page.url()).hash;
      await gui.close();
      const restored = await start();
      await page.goto(restored.origin + '/' + anchor);
      await page.getByText('PDF：手机附件.pdf · 3 页').waitFor();
      await evidence.click();
      assert.equal(await page.locator('#mobile-evidence pre').innerText(), excerpt);
      assert.equal(sent.length, 3);
    }
  );

test('source-bound PDF is explicit, single-operator and unavailable through a mounted host', async (t) => {
  for (const extra of [
    { pdfEvidence: true },
    { pdfEvidence: 'source-bound@2' },
    { gateway: liveConfig.gateway },
    { connectivity: { web: true } },
    { goMimoFallback: 'exact-go-model-not-found@1' },
    { openAIBackup: {} },
    { geminiFreeBackup: {} },
    { reasoningEffortProfile: {} }
  ]) {
    assert.throws(() => prepareGuiLiveConfig({ ...localPdf, ...extra }, env), {
      code: 'GUI_PDF_EVIDENCE_CONFIG_INVALID'
    });
  }
  const options = { liveConfig: localPdf, env, projectDir: 'test-output/pdf-not-mounted' };
  for (const invoke of [
    () => createLocalGuiWorkspace({ ...options, origin: 'http://127.0.0.1:7777' }),
    () => startLocalScheduledWorker(options),
    () => startLocalGui({ ...options, processRole: 'web' }),
    () => startLocalGui({ ...options, resolveOwnerMemoryCapture: () => undefined }),
    () =>
      startLocalGui({
        ...options,
        scheduleManagement: {
          handle() {},
          available() {
            return true;
          }
        }
      })
  ])
    await assert.rejects(invoke(), { message: 'GUI_PDF_EVIDENCE_LOCAL_ONLY' });
  for (const config of [null, bringYourOwn]) {
    const { start, sent } = await launch(t, config);
    const gui = await start();
    const state = await gui.get('/api/workspace').then((r) => r.json());
    assert.ok(!state.capabilities.includes('pdf-attachment'));
    const path = await createPath(gui);
    assert.equal((await gui.upload(path, pdf('text'))).status, 404);
    assert.equal(sent.length, 0);
  }
});

test('Responses is an exact, explicit primary; incompatible profiles cannot inherit PDF permissions', async () => {
  const { config, apiKey, openAIKey } = prepareGuiLiveConfig(responsesPdf, env);
  assert.equal(config.gateway.protocol, 'responses');
  assert.equal(apiKey, env.ETF_OPENAI_API_KEY);
  assert.equal(openAIKey, undefined);
  assert.doesNotMatch(JSON.stringify(config), /fixture-placeholder/);
  assert.throws(
    () => prepareGuiLiveConfig(responsesPdf, { ETF_GUI_PROVIDER_KEY: env.ETF_GUI_PROVIDER_KEY }),
    { code: 'OPENAI_RESPONSES_KEY_MISSING' }
  );
  for (const change of [
    { provider: 'other' },
    { endpoint: 'https://api.openai.com/v1/chat/completions' },
    { endpoint: 'https://other.invalid/v1/responses' },
    { endpoint: responsesPdf.gateway.endpoint + '?' },
    { model: 'other' },
    { protocol: 'chat-completions' },
    { protocol: 'other' },
    { stream: true },
    { apiKeyEnv: 'ETF_GUI_PROVIDER_KEY' },
    { maxOutputTokens: undefined },
    { maxOutputTokens: 0 },
    { maxOutputTokens: 32769 }
  ]) {
    assert.throws(() =>
      prepareGuiLiveConfig(
        { ...responsesPdf, gateway: { ...responsesPdf.gateway, ...change } },
        env
      )
    );
  }
  assert.throws(() =>
    prepareGuiLiveConfig({ gateway: responsesPdf.gateway, limits: responsesPdf.limits }, env)
  );
  assert.throws(() => prepareGuiLiveConfig({ ...responsesPdf, openAIBackup: {} }, env));
  await assert.rejects(
    createLocalGuiWorkspace({
      liveConfig: responsesPdf,
      env,
      projectDir: 'test-output/pdf-not-mounted',
      origin: 'http://127.0.0.1:7777'
    }),
    { message: 'GUI_PDF_EVIDENCE_LOCAL_ONLY' }
  );
});

function sourceBoundTest(label, scenario) {
  for (const config of [localPdf, responsesPdf])
    test(label + ': ' + config.gateway.provider, (t) => scenario(t, config));
}

sourceBoundTest(
  'own-provider PDF verifies the original and physical page after a blank; consent and conversation scope survive restart',
  async (t, config) => {
    const { start, sent, projectDir } = await launch(t, config),
      gui = await start();
    const workspace = await gui.get('/api/workspace').then((r) => r.json());
    assert.ok(workspace.capabilities.includes('pdf-attachment'));
    assert.ok(!workspace.liveNotice.freeform);
    for (const feature of [
      'deep-research',
      'daily-watch',
      'owner-memory',
      'schedule-management',
      'financial-chart-skill'
    ])
      assert.ok(!workspace.capabilities.includes(feature));
    const path = await createPath(gui),
      other = await createPath(gui);
    assert.equal(
      (await gui.upload(path, pdf('text'), 'sample.pdf', { origin: 'https://example.invalid' }))
        .status,
      403
    );
    assert.equal((await gui.upload(path, pdf('blank'))).status, 422);
    const response = await gui.upload(path, pdf('text'), 'sample.pdf');
    assert.equal(response.status, 201);
    const attachment = await response.json();
    const snapshot = async () =>
      (await loadProjectSources({ projectDir, manifestSha256: attachment.id })).pdfSnapshot;
    const original = await snapshot();
    assert.equal(original.originalSha256, fixture.documents.text.sha256);
    assert.deepEqual(Buffer.from(original.originalBase64, 'base64'), pdf('text'));
    assert.equal(original.pages[1], '');
    assert.match(original.pages[2], /Physical page three/);
    const message = {
      messageId: 'physical-three',
      question: 'What is on page 3?',
      attachmentId: attachment.id,
      approveLive: true
    };
    for (const fields of [
      { approveLive: false },
      { sourceId: workspace.sources[0].id },
      { attachmentId: undefined },
      { attachmentId: undefined, sourceId: attachment.id },
      { researchDepth: 'deep' },
      { skillId: 'auto' }
    ])
      assert.equal((await gui.post(path + '/messages', { ...message, ...fields })).status, 400);
    const wrong = await gui.post(other + '/messages', message);
    assert.equal((await wrong.json()).error, 'GUI_PDF_ATTACHMENT_UNKNOWN');
    assert.equal(sent.length, 0);
    assert.equal((await gui.post(path + '/messages', message)).status, 202);
    const turn = await settled(gui, path, message.messageId);
    assert.equal(turn.status, 'completed', JSON.stringify(turn));
    assert.deepEqual(turn.attachment, attachment);
    assert.doesNotMatch(JSON.stringify(turn), /opaque_|fixture-placeholder/);
    assert.equal(turn.output.sources.length, 1);
    const [citation] = turn.output.sources;
    assert.equal(citation.pdfPage, 3);
    assert.equal(citation.text, original.pages[2]);
    assert.equal(citation.sha256, createHash('sha256').update(citation.text).digest('hex'));
    assert.ok(turn.output.report.text.includes(citation.text.trim() + ' [1]'));
    assert.equal(sent.length, 3);
    for (const body of sent) {
      assert.ok(
        body.tools.every((tool) =>
          ['read_result', 'read_pdf_page', 'read_pdf_cell', 'save_report'].includes(
            config === responsesPdf ? tool.name : tool.function.name
          )
        )
      );
      assert.doesNotMatch(JSON.stringify(body), /Edition A: 120|JVBERi0x/);
    }
    const report = path + '/messages/' + message.messageId + '/report.md';
    assert.equal(await gui.get(report).then((r) => r.text()), turn.output.report.text);
    await gui.close();
    const cold = await start();
    assert.deepEqual(await snapshot(), original);
    assert.deepEqual(await settled(cold, path, message.messageId), turn);
    assert.equal(await cold.get(report).then((r) => r.text()), turn.output.report.text);
    assert.equal((await cold.post(path + '/messages', message)).status, 202);
    assert.equal(sent.length, 3);
    const seed = {
      messageId: 'next-seed',
      question: 'Fees?',
      approveLive: true,
      sourceId: workspace.sources[0].id
    };
    assert.equal((await cold.post(path + '/messages', seed)).status, 202);
    const next = await settled(cold, path, seed.messageId);
    assert.equal(next.status, 'completed', JSON.stringify(next));
    assert.match(next.output.report.text, /0\.20%/);
    assert.doesNotMatch(
      JSON.stringify(sent.slice(3)),
      /Physical page three|sample\.pdf|opaque_read_pdf_page/
    );
  }
);

sourceBoundTest(
  'a refused PDF request never falls back or silently resends; the unknown receipt remains',
  async (t, config) => {
    const { start, sent, projectDir } = await launch(t, config, 429);
    const gui = await start(),
      path = await createPath(gui);
    const { id } = await gui.upload(path, pdf('text')).then((r) => r.json());
    const message = {
      messageId: 'refused',
      question: 'Read page 1',
      attachmentId: id,
      approveLive: true
    };
    assert.equal((await gui.post(path + '/messages', message)).status, 202);
    const turn = await settled(gui, path, message.messageId);
    assert.equal(turn.status, 'failed');
    assert.equal(
      turn.code,
      config === responsesPdf ? 'OPENAI_RESPONSES_HTTP_429' : 'PROVIDER_HTTP_429'
    );
    assert.doesNotMatch(JSON.stringify(turn), /upstream-private-detail|fixture-placeholder/);
    const usage = () => inspectResearchCapacity({ projectDir, runId: turn.runId });
    const receipt = await usage();
    assert.equal(receipt.requests.length, 1);
    assert.equal(receipt.requests[0].state, 'unknown');
    await gui.close();
    const cold = await start();
    assert.deepEqual(await settled(cold, path, message.messageId), turn);
    assert.equal((await cold.post(path + '/messages', message)).status, 202);
    assert.equal((await cold.post(path + '/messages/refused/work', {})).status, 400);
    assert.equal(
      (await cold.post(path + '/messages/refused/work', { approveLive: true })).status,
      409
    );
    assert.equal(sent.length, 1);
    assert.deepEqual(await usage(), receipt);
  }
);

test('source-bound PDF acceptance distinguishes refusal before transport from an unknown dispatch', async (t) => {
  let dispatchedAt;
  const { start, sent, projectDir } = await launch(t, responsesPdf, 'transport-unknown', (at) => {
    dispatchedAt = at;
  });
  const gui = await start();
  const path = await createPath(gui);
  const { id } = await gui.upload(path, pdf('text')).then((r) => r.json());
  const message = {
    messageId: 'paid-diagnostic-fixture',
    question: 'Read physical page three (synthetic fixture).',
    attachmentId: id
  };
  const refusedStart = performance.now();
  assert.equal(
    (await gui.post(path + '/messages', { ...message, approveLive: false })).status,
    400
  );
  const refusedEnd = performance.now();
  assert.equal(sent.length, 0);
  assert.equal(dispatchedAt, undefined);
  assert.deepEqual((await gui.get(path).then((r) => r.json())).messages, []);
  const refusal = await acceptanceDiagnostic(t, projectDir, 'pdf', 1, [
    observed('authorization', 'refused', refusedStart, refusedEnd),
    observed('physical-dispatch', 'refused-before-dispatch', refusedStart, refusedEnd)
  ]);
  assert.deepEqual(
    refusal.map((row) => row.code),
    ['refused', 'refused-before-dispatch']
  );

  const approvalStart = performance.now();
  assert.equal((await gui.post(path + '/messages', { ...message, approveLive: true })).status, 202);
  const approvalObserved = performance.now();
  const turn = await settled(gui, path, message.messageId);
  const receiptObserved = performance.now();
  assert.equal(turn.status, 'failed');
  assert.equal(turn.code, 'OPENAI_RESPONSES_OUTCOME_UNKNOWN');
  assert.equal(sent.length, 1);
  assert.ok(Number.isFinite(dispatchedAt));
  const receipt = await inspectResearchCapacity({ projectDir, runId: turn.runId });
  assert.equal(receipt.requests.length, 1);
  assert.equal(receipt.requests[0].state, 'unknown');
  await gui.close();

  const restart = performance.now();
  const cold = await start();
  assert.deepEqual(await settled(cold, path, message.messageId), turn);
  assert.deepEqual(await inspectResearchCapacity({ projectDir, runId: turn.runId }), receipt);
  assert.equal(sent.length, 1);
  const unknown = await acceptanceDiagnostic(t, projectDir, 'pdf', 2, [
    observed('authorization', 'authorized', approvalStart, approvalObserved),
    observed('reservation', 'held', approvalStart, dispatchedAt),
    observed('physical-dispatch', 'attempted', approvalStart, dispatchedAt),
    observed('provider-receipt', 'outcome-unknown', dispatchedAt, receiptObserved),
    observed('cold-read', 'unchanged-after-failure', restart)
  ]);
  assert.deepEqual(
    unknown.map((row) => row.code),
    ['authorized', 'held', 'attempted', 'outcome-unknown', 'unchanged-after-failure']
  );
  assert.ok(unknown.every((row) => !row.usageReceiptComplete));
  assert.doesNotMatch(
    JSON.stringify([unknown, refusal]),
    /synthetic fixture|fixture-placeholder|provider response|paid-diagnostic-fixture/
  );
});

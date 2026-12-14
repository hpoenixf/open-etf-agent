import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createToolHost } from '../src/tools/host.mts';
import { createChatGateway } from '../src/providers/chat.mts';
import { run } from '../src/composition/runtime.mts';
import { openArtifactStore } from '../src/artifacts/store.mts';
import { startReader } from '../src/reader/server.mts';
import { sha256 } from '../src/artifacts/source.mts';
import { openPdfInput } from '../src/pdf/input.mts';
const directory = () => mkdtemp(join(tmpdir(), 'open-pdf-delivery-'));
const fixture = JSON.parse(
  await readFile(new URL('../fixtures/local-pdf.json', import.meta.url), 'utf8')
).documents.text;
const original = Buffer.from(fixture.base64, 'base64');
const pageCall = { id: 'page', name: 'read_pdf_page', arguments: { page: 3 } };
test('11.2 actual next Gateway encoding carries physical PDF identity into report and original attachment', async () => {
  const requests = [];
  let page;
  const response = (message, finish_reason) =>
    new Response(
      JSON.stringify({
        choices: [{ index: 0, message: { role: 'assistant', ...message }, finish_reason }]
      })
    );
  const gateway = createChatGateway({
    endpoint: 'https://example.invalid/v1/chat/completions',
    model: 'synthetic-offline-transport',
    apiKey: 'synthetic-not-a-secret',
    authorization: { providerApproved: true, syntheticDataApproved: true, costApproved: true },
    fetchImpl: async (_url, options) => {
      const request = JSON.parse(options.body);
      requests.push(request);
      const values = request.messages
        .filter((m) => m.role === 'tool')
        .map((m) => JSON.parse(m.content).value);
      const call = (name, args) =>
        response(
          {
            content: null,
            tool_calls: [
              {
                id: 'p' + requests.length,
                type: 'function',
                function: { name, arguments: JSON.stringify(args) }
              }
            ]
          },
          'tool_calls'
        );
      if (requests.length === 1) {
        const tool = request.tools.find((t) => t.function.name === 'read_pdf_page');
        assert.deepEqual(Object.keys(tool.function.parameters.properties), ['page']);
        return call('read_pdf_page', { page: 3 });
      }
      if (requests.length === 2) {
        page = values.at(-1);
        assert.match(page.text, /Physical page three/);
        assert.equal(page.page, 3);
        assert.equal(page.pdf.originalSha256, sha256(original));
        assert.ok(!page.text.includes('Edition A'));
        return call('read_result', { resultRef: page.resultRef });
      }
      if (requests.length === 3) {
        assert.deepEqual(values.at(-1), page);
        return call('save_report', {
          text: 'Selected physical page, text-layer evidence only. [1]',
          sourceIds: [page.sourceId]
        });
      }
      return response({ content: 'Saved original PDF and page-linked report.' }, 'stop');
    }
  });
  const outcome = await run({
    question: 'Read exactly physical PDF page3.',
    gateway,
    pdfInput: {},
    allowedTools: ['read_pdf_page', 'read_result', 'save_report'],
    outputRoot: await directory()
  });
  assert.equal(outcome.status, 'completed');
  assert.equal(requests.length, 4);
  const manifest = JSON.parse(await readFile(join(outcome.directory, 'manifest.json'), 'utf8'));
  assert.equal(manifest.synthetic, true);
  assert.equal(manifest.sources[0].page, 3);
  assert.deepEqual(manifest.sources[0].pdf, page.pdf);
  assert.deepEqual(outcome.receipt.attachmentIds, [page.pdf.originalArtifactId]);
  const store = await openArtifactStore({ directory: outcome.directory, readOnly: true });
  const revision = await store.readRevision(outcome.receipt.revisionId);
  assert.deepEqual(revision.sources[0].pdf, page.pdf);
  assert.deepEqual((await store.read(page.pdf.originalArtifactId)).bytes, original);
  const report = (await store.read(outcome.receipt.artifactId)).bytes.toString();
  assert.ok(report.includes(page.pdf.originalSha256));
  assert.ok(report.includes('selected physical page 3/3'));
});
test('11.2 PDF authority is opt-in and model-supplied paths never dispatch', async () => {
  const ordinary = await createToolHost({ directory: await directory() });
  assert.equal((await ordinary.execute(pageCall)).status, 'rejected');
  const host = await createToolHost({ directory: await directory(), pdfInput: {} });
  try {
    const result = await host.execute({
      ...pageCall,
      arguments: { page: 1, path: '/unapproved.pdf' }
    });
    assert.equal(result.status, 'rejected');
    assert.equal(result.dispatched, false);
  } finally {
    await host.close();
  }
});
test('11.2 PDF provenance cannot be stripped from an acquired tool result', async () => {
  const host = await createToolHost({ directory: await directory(), pdfInput: {} });
  try {
    const result = await host.execute(pageCall);
    assert.equal(result.status, 'succeeded');
    const bad = structuredClone(result);
    delete bad.value.pdf;
    await assert.rejects(host.verifyResult(pageCall, bad));
  } finally {
    await host.close();
  }
});
test('11.2 original PDF tampering remains integrity failure not optional unavailability', async () => {
  const d = await directory();
  const host = await createToolHost({ directory: d, pdfInput: {} });
  try {
    const result = await host.execute(pageCall);
    assert.equal(result.status, 'succeeded');
    const store = await openArtifactStore({ directory: d });
    const pdf = await store.read(result.value.pdf.originalArtifactId);
    await writeFile(join(d, pdf.contentPath), Buffer.from('%PDF-corrupt'));
    await assert.rejects(host.verifyResult(pageCall, result));
    const saved = await host.execute({
      id: 'save',
      name: 'save_report',
      arguments: { text: 'Read page [1]', sourceIds: [result.value.sourceId] }
    });
    assert.equal(saved.status, 'rejected');
    assert.equal(host.receipt, null);
  } finally {
    await host.close();
  }
});
test('11.2 Result write failure reports already stored original PDF effect', async () => {
  const d = await directory();
  const host = await createToolHost({ directory: d, pdfInput: {} });
  try {
    await rename(join(d, 'results'), join(d, 'results-before-fault'));
    await writeFile(join(d, 'results'), 'controlled blocking file');
    const result = await host.execute(pageCall);
    assert.equal(result.status, 'failed');
    assert.equal(result.dispatched, true);
    assert.equal(result.artifactEffects.length, 1);
    const store = await openArtifactStore({ directory: d });
    assert.deepEqual((await store.read(result.artifactEffects[0].artifactId)).bytes, original);
  } finally {
    await host.close();
  }
});
test('11.2 cancellation after original PDF commit preserves its real artifact effect', async () => {
  const store = await openArtifactStore({ directory: await directory() });
  const controller = new AbortController();
  let committed;
  const owner = openPdfInput({
    input: {},
    store: {
      async put(...args) {
        committed = await store.put(...args);
        controller.abort();
        return committed;
      }
    }
  });
  try {
    await assert.rejects(owner.readPage(1, { signal: controller.signal }), (error) => {
      assert.equal(error.code, 'PDF_CANCELLED');
      assert.deepEqual(error.artifactEffects, [
        { kind: 'artifact', artifactId: committed.artifactId }
      ]);
      return true;
    });
    assert.deepEqual((await store.read(committed.artifactId)).bytes, original);
  } finally {
    await owner.close();
  }
});
test('11.2 active PDF parsing is not silently offered as durable recovery', async () => {
  let dispatch = 0;
  await assert.rejects(
    run({
      question: 'No unimplemented durable PDF profile.',
      gateway: {
        mode: 'fixture',
        async next() {
          dispatch++;
        }
      },
      pdfInput: {},
      durable: {
        store: {
          create() {
            dispatch++;
          }
        },
        grantId: 'synthetic',
        bindings: { gateway: { mode: 'fixture' }, plugins: [], adapters: [] }
      }
    }),
    (error) => error.code === 'PDF_ACTIVE_RECOVERY_UNSUPPORTED'
  );
  assert.equal(dispatch, 0);
});
test('11.2 existing Reader downloads PDF as an attachment with original bytes', async () => {
  const d = await directory();
  const host = await createToolHost({ directory: d, pdfInput: {} });
  let reader;
  try {
    const page = await host.execute(pageCall);
    assert.equal(page.status, 'succeeded');
    reader = await startReader({ directory: d });
    const response = await fetch(reader.origin + '/artifacts/' + page.value.pdf.originalArtifactId);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/pdf');
    assert.match(response.headers.get('content-disposition'), /^attachment;.*\.pdf"$/);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), original);
  } finally {
    await reader?.close();
    await host.close();
  }
});

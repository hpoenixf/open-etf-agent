import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scanFixture } from './fixtures/selected-pdf-scan.mjs';
import {
  createResearchProject,
  submitResearchTask,
  workResearchTask,
  inspectResearchTask,
  inspectResearchRequests,
  readResearchReport,
  readResearchOutput,
  cancelResearchTask,
  controlResearchTask
} from '../src/research-project/project.mts';
import { importProjectSources } from '../src/research-project/sources.mts';
import { runResearchCli } from '../src/research-project/cli.mts';
import { sha256, validateSource } from '../src/artifacts/source.mts';
import { renderSelectedPage } from '../src/pdf/render-selected-page.mts';
import { caution, visualSourceId } from '../src/pdf/visual-proof.mts';

const available = {
  skip:
    (!existsSync('/usr/bin/prlimit') || !existsSync('/usr/bin/pdftoppm')) &&
    'requires Linux Poppler and prlimit'
};
const config = {
  schemaVersion: 'research-project@1',
  gateway: {
    mode: 'live',
    provider: 'openai-direct',
    protocol: 'responses',
    endpoint: 'https://api.openai.com/v1/responses',
    model: 'gpt-6.1-terra',
    apiKeyEnv: 'ETF_OPENAI_API_KEY',
    maxOutputTokens: 1024
  },
  capabilities: ['pdf', 'report'],
  limits: { model: 3, maxRounds: 3, maxTools: 2, tool: 2 }
};
const authority = { dataApproved: true, costApproved: true, providerApproved: true };
const question = 'Which two-digit number appears on this scan?';
const apiKey = 'synthetic-only-placeholder-visual';
const reply = (items) =>
  Response.json({
    object: 'response',
    model: config.gateway.model,
    status: 'completed',
    output: items,
    usage: { input_tokens: 320, output_tokens: 40, total_tokens: 360 }
  });
const call = (name, args) =>
  reply([
    {
      type: 'function_call',
      call_id: 'call_' + name,
      name,
      arguments: JSON.stringify(args),
      status: 'completed'
    }
  ]);
const final = () =>
  reply([
    {
      type: 'message',
      role: 'assistant',
      status: 'completed',
      content: [{ type: 'output_text', text: 'Possibly 42. Check the original.' }]
    }
  ]);
async function setup(t, override = config) {
  await mkdir('test-output', { recursive: true });
  const projectDir = await mkdtemp(resolve('test-output/scan-'));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  await createResearchProject({ directory: projectDir, config: override });
  const path = join(projectDir, 'pages.pdf');
  const bytes = scanFixture();
  await writeFile(path, bytes);
  const bundle = await importProjectSources({ projectDir, files: [path] });
  const ref = { projectDir, runId: 'scan' };
  const submit = (extra = {}) =>
    submitResearchTask({
      ...ref,
      question,
      sourceManifestSha256: bundle.manifestSha256,
      sendImagePage: 2,
      authorization: authority,
      ...extra
    });
  const work = (fetchImpl, extra = {}) => workResearchTask({ ...ref, apiKey, fetchImpl, ...extra });
  return { ref, projectDir, path, bytes, bundle, submit, work };
}
test(
  'one explicit physical page travels once on the original reservation; saved visual evidence reopens',
  available,
  async (t) => {
    const { ref, projectDir, path, bundle, bytes, work } = await setup(t);
    const second = await renderSelectedPage(bundle.pdfSnapshot, 2),
      first = await renderSelectedPage(bundle.pdfSnapshot, 1);
    const v = second.receipt;
    assert.notEqual(v.imageSha256, first.receipt.imageSha256);
    assert.equal(v.originalSha256, sha256(bytes));
    assert.equal(v.page, 2);
    assert.ok(v.imageBytes <= 300 * 1024 && v.width <= 1024 && v.height <= 1024);
    const request = join(projectDir, 'question.md');
    await writeFile(request, question);
    let out = '',
      error = '';
    const submit = () =>
      runResearchCli(
        [
          'run',
          'submit',
          '--project',
          projectDir,
          '--run',
          ref.runId,
          '--manifest',
          bundle.manifestSha256,
          '--question',
          request,
          '--send-image-page',
          '2',
          '--approve-provider',
          '--approve-data',
          '--approve-cost'
        ],
        { stdout: { write: (s) => (out += s) }, stderr: { write: (s) => (error += s) } }
      );
    assert.equal(await submit(), 0, error);
    assert.deepEqual(JSON.parse(out).visualPdf, v);
    const requests = [];
    const transport = async (url, init, ticket) => {
      const body = JSON.parse(init.body);
      requests.push({ url: String(url), body, ticket });
      if (requests.length === 1) return call('read_pdf_page', { page: 2 });
      if (requests.length === 2)
        return call('save_report', {
          text: '# Observed scan\n\nPossibly 42 [1].',
          sourceIds: [visualSourceId(v)]
        });
      return final();
    };
    await work(transport);
    const { run } = await inspectResearchTask(ref);
    assert.equal(
      run.status,
      'completed',
      JSON.stringify({
        status: run.status,
        phase: run.snapshot.phase,
        code: run.snapshot.code,
        count: requests.length,
        err: run.snapshot.outcome?.code
      })
    );
    assert.equal(requests.length, 3);
    for (const [i, { url, body, ticket }] of requests.entries()) {
      assert.equal(url, config.gateway.endpoint);
      assert.equal(ticket.runId, ref.runId);
      assert.equal(ticket.modelOrdinal, i + 1);
      assert.equal(body.store, false);
      const raw = JSON.stringify(body);
      assert.equal(raw.includes(bytes.toString('base64')), false);
      assert.equal(raw.includes(first.imageURL), false);
      assert.equal(raw.includes(second.imageURL), i === 1);
      assert.equal(raw.split('data:image/').length - 1, i === 1 ? 1 : 0);
      assert.ok(Buffer.byteLength(raw) <= 500 * 1024);
      assert.equal(
        body.tool_choice?.name ?? body.tool_choice,
        ['read_pdf_page', 'save_report', 'none'][i]
      );
    }
    assert.deepEqual(
      requests[1].body.tools.find((tool) => tool.name === 'save_report').parameters.properties
        .sourceIds.items.enum,
      [visualSourceId(v)]
    );
    const tickets = await inspectResearchRequests(
      {
        ...ref,
        reservations: [1, 2, 3].map((modelOrdinal) => ({ rootId: ref.runId, modelOrdinal }))
      },
      true
    );
    // The visual warning must not detach the summary from its original usage receipt.
    assert.deepEqual(
      tickets.map((ticket) => ticket?.usageReceipt?.total),
      [360, 360, 360]
    );
    const cold = await readResearchReport(ref);
    const src = cold.revision.sources[0];
    assert.deepEqual(src.pdf.visual, v);
    assert.equal(src.pdf.extraction, 'visual-inference');
    assert.equal(src.pdf.visualInspection, 'unverified');
    assert.equal(src.page, 2);
    assert.equal(src.pdf.originalSha256, sha256(bytes));
    assert.ok(cold.report.text.startsWith('> ' + caution));
    assert.ok(cold.report.text.includes('physical page 2/2'));
    assert.ok(cold.report.text.includes(v.imageSha256));
    assert.ok(cold.report.text.includes(v.originalSha256));
    assert.doesNotMatch(cold.report.text, /text-layer only|data:image/);
    assert.throws(() => validateSource({ ...src, page: 1 }));
    assert.throws(() => validateSource({ ...src, pdf: { ...src.pdf, extraction: 'text-layer' } }));
    assert.throws(() => validateSource({ ...src, pdf: { ...src.pdf, cell: {} } }));
    assert.throws(() => validateSource({ ...src, text: '42', sha256: sha256('42') }));
    const publicView = await readResearchOutput(ref);
    assert.doesNotMatch(JSON.stringify(publicView), /data:image/);
    assert.ok(!JSON.stringify(run).includes(second.imageURL));
    await work(transport);
    assert.equal(requests.length, 3);
    assert.equal((await readResearchReport(ref)).report.sha256, cold.report.sha256);
    await writeFile(path, scanFixture(['42', '17']));
    const changed = await importProjectSources({ projectDir, files: [path] });
    assert.notEqual(changed.manifestSha256, bundle.manifestSha256);
    await assert.rejects(
      submitResearchTask({
        ...ref,
        question,
        sourceManifestSha256: changed.manifestSha256,
        sendImagePage: 2,
        authorization: authority
      }),
      /PROJECT_TASK_ALREADY_DEFINED/
    );
    assert.equal((await readResearchReport(ref)).report.sha256, cold.report.sha256);
  }
);

test(
  'visual consent, provider support and page bounds precede any network request',
  available,
  async (t) => {
    const { submit, ref, work, bundle } = await setup(t);
    for (const sendImagePage of [0, 3, 1.5, '2'])
      await assert.rejects(submit({ sendImagePage }), /PDF_INVALID_PAGE/);
    for (const key of Object.keys(authority))
      await assert.rejects(
        submit({ authorization: { ...authority, [key]: false } }),
        /PROJECT_LIVE_APPROVAL_REQUIRED/
      );
    await assert.rejects(
      setup(t, { ...config, allowedTools: ['save_report'] }),
      /PROJECT_INVALID_FIELDS/
    );
    const unsupported = await setup(t, {
      ...config,
      gateway: { mode: 'fixture', provider: 'fixture', protocol: 'fixture@1', model: 'fixture' }
    });
    await assert.rejects(unsupported.submit(), /PDF_VISUAL_ROUTE_UNAVAILABLE/);
    await assert.rejects(
      renderSelectedPage({ ...bundle.pdfSnapshot, pages: ['', 'native text'] }, 2),
      /PDF_VISUAL_REQUIRES_SCAN/
    );
    await submit();
    await assert.rejects(submit({ sendImagePage: 1 }), /PROJECT_TASK_ALREADY_DEFINED/);
    await cancelResearchTask(ref);
    let calls = 0;
    await work(async () => {
      calls++;
      return final();
    }).catch(() => {});
    assert.equal(calls, 0);
    assert.equal((await inspectResearchTask(ref)).run.status, 'cancelled');
  }
);

test('revoking the original Run blocks image dispatch', available, async (t) => {
  const { submit, ref, work } = await setup(t);
  await submit();
  await controlResearchTask({ ...ref, kind: 'revoke', controlId: 'revoke-source' });
  let calls = 0;
  await work(async () => {
    calls++;
    return final();
  }).catch(() => {});
  assert.equal(calls, 0);
});

test('a changed retained original invalidates an accepted page', available, async (t) => {
  const { submit, projectDir, bytes, work } = await setup(t);
  await submit();
  const object = join(projectDir, 'sources', 'objects', sha256(bytes) + '.pdf');
  assert.deepEqual(await readFile(object), bytes);
  await writeFile(object, scanFixture(['42', '17']));
  let calls = 0;
  await assert.rejects(
    work(async () => {
      calls++;
      return final();
    }),
    /PROJECT_SOURCE_HASH_MISMATCH/
  );
  assert.equal(calls, 0);
});
test(
  'interruption after read leaves the following image subject to cancellation or revocation',
  available,
  async (t) => {
    for (const action of ['cancel', 'revoke']) {
      const { ref, submit, work } = await setup(t);
      await submit();
      let calls = 0,
        images = 0;
      const transport = async (_, { body }) => {
        calls++;
        images += body.includes('data:image/') ? 1 : 0;
        return call('read_pdf_page', { page: 2 });
      };
      const stop = new AbortController();
      const paused = await work(transport, {
        hostSignal: stop.signal,
        onCheckpoint({ phase }) {
          if (phase === 'result-consumed') stop.abort();
        }
      });
      assert.equal(paused.workerStatus, 'interrupted');
      assert.equal(calls, 1);
      if (action === 'cancel') await cancelResearchTask(ref);
      else await controlResearchTask({ ...ref, kind: 'revoke', controlId: 'revoke-after-page' });
      await work(transport).catch(() => {});
      assert.equal(calls, 1);
      assert.equal(images, 0);
    }
  }
);

test(
  'a wrong page request never receives an image and an uncertain upload is not replayed',
  available,
  async (t) => {
    for (const action of ['wrong', 'uncertain']) {
      const { ref, submit, work } = await setup(t);
      await submit();
      let calls = 0,
        images = 0;
      const transport = async (_, { body }) => {
        calls++;
        images += body.includes('data:image/') ? 1 : 0;
        if (calls === 1) return call('read_pdf_page', { page: action === 'wrong' ? 1 : 2 });
        throw new Error('lost response after upload');
      };
      await work(transport).catch(() => {});
      const { run } = await inspectResearchTask(ref);
      assert.notEqual(run.status, 'completed');
      assert.equal(images, action === 'wrong' ? 0 : 1);
      await work(transport).catch(() => {});
      assert.equal(calls, action === 'wrong' ? 1 : 2);
      assert.equal(images, action === 'wrong' ? 0 : 1);
      await assert.rejects(readResearchReport(ref));
    }
  }
);

test(
  'large scanned image is rejected at the renderer before it can be approved for dispatch',
  available,
  async (t) => {
    const { projectDir, path, submit } = await setup(t);
    const bytes = scanFixture(['17', 'noise']);
    assert.ok(bytes.length < 1048576);
    await writeFile(path, bytes);
    const large = await importProjectSources({ projectDir, files: [path] });
    await assert.rejects(
      submit({ sourceManifestSha256: large.manifestSha256 }),
      /PDF_VISUAL_LIMIT/
    );
  }
);

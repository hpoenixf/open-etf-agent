import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { runResearchCli } from '../src/research-project/cli.mts';
import { inspectResearchTask, workResearchTask } from '../src/research-project/project.mts';
import { ORIGINAL_READ_OUTCOME } from '../src/web/original-read-outcome.mts';
import { inspectWebAcquisition } from '../src/web/acquisition.mts';
import { createHash } from 'node:crypto';
import { mockWebNetwork } from './fixtures/web-network.mjs';
import { multiPagePdf } from './fixtures/native-table-pdf.mjs';

const endpoint = 'https://opencode.ai/inference/go/openai/v1/chat/completions';
const config = {
  schemaVersion: 'research-project@1',
  capabilities: ['report'],
  gateway: {
    mode: 'live',
    provider: 'opencode-go-owner',
    protocol: 'chat-completions',
    model: 'fixture-model',
    endpoint,
    apiKeyEnv: 'ETF_FIXTURE_KEY'
  },
  ownerConnectivity: { web: true, linkedPdf: true, evidenceReadOutcomes: true }
};
const robots = (url) => new URL('/robots.txt', url).href;
const allowed = { body: 'User-agent: *\nAllow: /\n' };
const proposal = (...tools) =>
  Response.json({
    choices: [{ message: { role: 'assistant', tool_calls: tools }, finish_reason: 'tool_calls' }]
  });
const call = (id, name, args) => ({
  type: 'function',
  id,
  function: { name, arguments: JSON.stringify(args) }
});
const htmlCall = (id, url) => call(id, 'public_web_read', { url });
const pdfCall = (id, linkId, page) => call(id, 'public_web_linked_pdf_page', { linkId, page });
const final = (content) =>
  Response.json({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] });
const toolValues = (request) =>
  request.messages
    .filter((message) => message.role === 'tool')
    .map((message) => JSON.parse(message.content).value);
const revision = (value) => value.readOutcome;
const readOptions = [
  '--approve-public-fetch',
  '--approve-provider',
  '--approve-data',
  '--approve-cost'
];

async function setup(t, { enabled = true } = {}) {
  const root = resolve('test-output');
  await mkdir(root, { recursive: true });
  const fixtureDir = await mkdtemp(join(root, 'original-read-outcomes-'));
  t.after(() => rm(fixtureDir, { recursive: true, force: true }));
  const projectDir = join(fixtureDir, 'project');
  const configPath = join(fixtureDir, 'config.json'),
    questionPath = join(fixtureDir, 'question.txt');
  await writeFile(
    configPath,
    JSON.stringify(enabled ? config : { ...config, ownerConnectivity: { web: true } })
  );
  await writeFile(questionPath, 'Check original material and distinguish missing evidence.');
  const cli = async (...args) => {
    let out = '',
      err = '';
    const code = await runResearchCli([...args, '--project', projectDir], {
      stdout: {
        write: (text) => {
          out += text;
        }
      },
      stderr: {
        write: (text) => {
          err += text;
        }
      }
    });
    return {
      code,
      ...(out ? { value: JSON.parse(out) } : {}),
      ...(err ? { error: JSON.parse(err) } : {})
    };
  };
  const init = await cli('project', 'init', '--config', configPath);
  assert.equal(init.code, 0, JSON.stringify(init.error));
  const submit = (runId, ...options) =>
    cli('run', 'submit', '--run', runId, '--question', questionPath, ...options);
  return { projectDir, cli, submit };
}

test('durable CLI Run preserves HTML and bounded physical PDF evidence across a timeout and a robots refusal', async (t) => {
  const { projectDir, cli, submit } = await setup(t);
  const good = 'https://reports.example.com/official',
    pdf = 'https://reports.example.com/annual.pdf';
  const slow = 'https://slow.example.com/annual',
    denied = 'https://blocked.example.com/private';
  const pdfBytes = multiPagePdf(
    Array.from({ length: 68 }, (_, i) => [
      [740, [50, `Synthetic financial report physical page ${i + 1}.`]]
    ])
  );
  const realTimeout = globalThis.setTimeout,
    deadlines = [];
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => {
    const handle = realTimeout(fn, ms, ...args);
    if (ms === 30000)
      deadlines.push(() => {
        clearTimeout(handle);
        fn(...args);
      });
    return handle;
  });
  const network = mockWebNetwork(t, {
    routes: {
      [robots(good)]: allowed,
      [good]: {
        body: `<html><body><p>Synthetic release confirmed readership.</p><a href="${pdf}">Annual report</a></body></html>`,
        headers: { 'content-type': 'text/html' }
      },
      [pdf]: { body: pdfBytes, headers: { 'content-type': 'application/pdf' } },
      [robots(slow)]: allowed,
      [slow]: () => {
        queueMicrotask(deadlines.at(-1));
        return { hang: true, closeOnDestroy: true };
      },
      [robots(denied)]: { body: 'User-agent: *\nDisallow: /private\n' }
    }
  });
  const runId = 'fixture-known-and-unavailable';
  const submitted = await submit(runId, ...readOptions);
  assert.equal(submitted.code, 0);
  assert.deepEqual(await submit(runId, ...readOptions), submitted);
  let body,
    providers = 0,
    fixtureError;
  const work = {
    projectDir,
    runId,
    apiKey: 'synthetic-placeholder',
    async fetchImpl(url, { body: requestBody }) {
      try {
        assert.equal(String(url), endpoint);
        providers++;
        const values = toolValues(JSON.parse(requestBody));
        if (!values.length) return proposal(htmlCall('read-html', good));
        const [html, selected, beyond, closed, closedAgain, refused, refusedAgain] = values;
        assert.match(html.text, /Synthetic release confirmed/);
        assert.equal(revision(html).status, 'verified');
        const linkId = html.pdfLinks.links[0].id;
        if (values.length === 1) return proposal(pdfCall('pdf-page-7', linkId, 7));
        assert.match(selected.text, /physical page 7\./);
        assert.deepEqual(revision(selected).coverage, {
          format: 'pdf-text-layer',
          page: 7,
          retainedPages: 64,
          complete: false
        });
        assert.equal(revision(selected).status, 'partial');
        assert.equal(revision(selected).citation, 'original-read');
        if (values.length === 2) return proposal(pdfCall('pdf-beyond-prefix', linkId, 65));
        assert.equal(revision(beyond).status, 'partial');
        assert.equal(revision(beyond).citation, 'link-only');
        assert.equal(beyond.sourceRef, undefined);
        if (values.length === 3)
          return proposal(
            htmlCall('slow-read', slow),
            htmlCall('slow-held', slow),
            htmlCall('denied-read', denied),
            htmlCall('denied-held', 'https://blocked.example.com/%70rivate#section')
          );
        assert.equal(closed.localRequestClosed, true);
        assert.equal(revision(closed).status, 'temporary-failure');
        assert.equal(revision(closed).retryAllowed, false);
        assert.equal(revision(closedAgain).acquisitionAttempt, undefined);
        assert.equal(revision(refused).status, 'rule-blocked');
        assert.equal(revision(refusedAgain).acquisitionAttempt, undefined);
        assert.equal(Object.hasOwn(closed, 'reason'), false);
        assert.equal(Object.hasOwn(refused, 'reason'), false);
        assert.equal(Object.hasOwn(refused, 'code'), false);
        body = `Synthetic release confirmed readership. [[WEB:${html.manifestSha256}:1]]\n\nThe bounded PDF excerpt is page 7. [[PDF:${selected.sourceRef}]]\n\nThe other original was unavailable. [Publisher link](${denied})`;
        return final(body);
      } catch (error) {
        fixtureError = error;
        throw error;
      }
    }
  };
  const abort = new AbortController();
  const paused = await workResearchTask({
    ...work,
    hostSignal: abort.signal,
    onCheckpoint(event) {
      if (event.phase === 'result-committed' && event.callId === 'pdf-page-7') abort.abort();
    }
  });
  assert.equal(paused.workerStatus, 'interrupted');
  assert.equal(providers, 2);
  assert.equal((await submit(runId, ...readOptions)).code, 0);
  const result = await workResearchTask(work);
  if (fixtureError) throw fixtureError;
  assert.equal(result.run.status, 'completed', String(result.run.snapshot.code));
  assert.equal(providers, 5);
  assert.deepEqual(
    network.calls.map((row) => row.url),
    [robots(good), good, robots(pdf), pdf, robots(slow), slow, robots(denied)]
  );
  const acquisitionId =
    'page-' +
    createHash('sha256')
      .update(JSON.stringify([runId, 'slow-read']))
      .digest('hex')
      .slice(0, 40);
  const native = await inspectWebAcquisition({ projectDir, acquisitionId });
  assert.equal(native.code, 'WEB_TIMEOUT');
  assert.equal(native.unknownRequests, 1);
  const { definition } = await inspectResearchTask({ projectDir, runId });
  assert.equal(definition.ownerEvidenceReadRevision, ORIGINAL_READ_OUTCOME);
  const { code, value } = await cli('run', 'report', '--run', runId);
  assert.equal(code, 0);
  assert.equal(value.answer.text, body);
  assert.equal(value.publication.content.text, body);
  assert.doesNotMatch(JSON.stringify(value), /WEB_TIMEOUT|WEB_ROBOTS_DISALLOWED/);
  assert.deepEqual(value.originalEvidence.counts, {
    verified: 1,
    partial: 2,
    'temporary-failure': 2,
    'rule-blocked': 2
  });
  assert.deepEqual(
    value.originalEvidence.citations.map((row) => [row.url, row.classification, row.status]),
    [
      [good, 'original-read', 'verified'],
      [pdf, 'original-read', 'partial'],
      [denied, 'link-only', undefined]
    ]
  );
  assert.deepEqual((await cli('run', 'report', '--run', runId)).value, value);
  const htmlAcquisition =
    'page-' +
    createHash('sha256')
      .update(JSON.stringify([runId, 'read-html']))
      .digest('hex')
      .slice(0, 40);
  await writeFile(join(projectDir, 'web-acquisitions', htmlAcquisition, 'terminal.json'), '{}');
  const damaged = await cli('run', 'report', '--run', runId);
  assert.equal(damaged.code, 0);
  assert.equal(damaged.value.answer.text, body);
  assert.equal(damaged.value.originalEvidence.availability, 'unavailable');
  assert.deepEqual(damaged.value.originalEvidence.citations, [
    { url: denied, classification: 'link-only' }
  ]);
});

test('new proposals can retry one settled temporary failure but a third source attempt is held', async (t) => {
  const { projectDir, cli, submit } = await setup(t);
  const runId = 'retry-bounded',
    url = 'https://retry.example.com/temporary';
  let dns = 0;
  const network = mockWebNetwork(t, {
    addresses: () => {
      dns++;
      return [];
    }
  });
  assert.equal((await submit(runId, ...readOptions)).code, 0);
  const result = await workResearchTask({
    projectDir,
    runId,
    apiKey: 'synthetic-placeholder',
    async fetchImpl(_url, { body }) {
      const values = toolValues(JSON.parse(body));
      if (values.length === 0) return proposal(htmlCall('first', url));
      if (values.length === 1) {
        assert.equal(revision(values[0]).retryAllowed, true);
        return proposal(htmlCall('retry', url), htmlCall('third', url));
      }
      assert.deepEqual(
        values.map((value) => [
          revision(value).status,
          revision(value).retryAllowed,
          revision(value).acquisitionAttempt
        ]),
        [
          ['temporary-failure', true, true],
          ['temporary-failure', false, true],
          ['temporary-failure', false, undefined]
        ]
      );
      return final(`The publisher source was temporarily unavailable. [Source](${url})`);
    }
  });
  assert.equal(result.run.status, 'completed', String(result.run.snapshot.code));
  assert.equal(dns, 2);
  assert.equal(network.calls.length, 0);
  const { value } = await cli('run', 'report', '--run', runId);
  assert.deepEqual(value.originalEvidence.citations, [{ url, classification: 'link-only' }]);
});

test('a settled linked PDF read can retry once; an unobserved linked timeout and HTTP error remain held', async (t) => {
  const { projectDir, cli, submit } = await setup(t);
  const source = 'https://reports.example.com/linked',
    interrupted = 'https://reports.example.com/retry.pdf';
  const slow = 'https://reports.example.com/slow.pdf',
    busy = 'https://reports.example.com/unavailable';
  const pdf = multiPagePdf([
    [[740, [50, 'Synthetic original recovered on retry.']]],
    [[740, [50, 'Second physical page from retained bytes.']]]
  ]);
  const htmlLinks = `<p>Two synthetic reports are listed.</p><a href="${interrupted}">Retry</a><a href="${slow}">Slow</a>`;
  const realTimeout = globalThis.setTimeout,
    deadlines = [];
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => {
    const handle = realTimeout(fn, ms, ...args);
    if (ms === 30000)
      deadlines.push(() => {
        clearTimeout(handle);
        fn(...args);
      });
    return handle;
  });
  const pdfHeaders = { 'content-type': 'application/pdf' };
  let attempts = 0;
  const network = mockWebNetwork(t, {
    routes: {
      [robots(source)]: allowed,
      [source]: { body: htmlLinks, headers: { 'content-type': 'text/html' } },
      [interrupted]: () =>
        ++attempts === 1
          ? { headers: pdfHeaders, abort: true }
          : { headers: pdfHeaders, body: pdf },
      [slow]: () => {
        queueMicrotask(deadlines.at(-1));
        return { hang: true, closeOnDestroy: true };
      },
      [busy]: { status: 503 }
    }
  });
  const runId = 'linked-retry';
  assert.equal((await submit(runId, ...readOptions)).code, 0);
  let fixtureError;
  const result = await workResearchTask({
    projectDir,
    runId,
    apiKey: 'synthetic-placeholder',
    async fetchImpl(_url, { body }) {
      try {
        const values = toolValues(JSON.parse(body));
        if (!values.length) return proposal(htmlCall('read-parent', source));
        const [parent, first, retried, cached, timeout, held, httpUnavailable, httpHeld] = values;
        const link = (target) => parent.pdfLinks.links.find((row) => row.url === target).id;
        if (values.length === 1) return proposal(pdfCall('pdf-first', link(interrupted), 1));
        assert.equal(revision(first).status, 'temporary-failure');
        assert.equal(revision(first).retryAllowed, true);
        if (values.length === 2) return proposal(pdfCall('pdf-retry', link(interrupted), 1));
        assert.match(retried.text, /recovered on retry\./);
        if (values.length === 3)
          return proposal(
            pdfCall('pdf-cached', link(interrupted), 2),
            pdfCall('pdf-timeout', link(slow), 1),
            pdfCall('pdf-timeout-repeat', link(slow), 2),
            htmlCall('http-busy', busy),
            htmlCall('http-busy-held', busy)
          );
        assert.match(cached.text, /Second physical page/);
        assert.equal(timeout.localRequestClosed, true);
        assert.deepEqual(
          [timeout, held, httpUnavailable, httpHeld].map((row) => [
            revision(row).status,
            revision(row).retryAllowed
          ]),
          Array.from({ length: 4 }, () => ['temporary-failure', false])
        );
        assert.equal(Object.hasOwn(first, 'code'), false);
        assert.equal(Object.hasOwn(httpUnavailable, 'reason'), false);
        return final(`The second page was available after recovery. [[PDF:${cached.sourceRef}]]`);
      } catch (error) {
        fixtureError = error;
        throw error;
      }
    }
  });
  if (fixtureError) throw fixtureError;
  assert.equal(result.run.status, 'completed', String(result.run.snapshot.code));
  assert.equal(attempts, 2);
  assert.equal(network.calls.filter((row) => row.url === slow).length, 1);
  assert.equal(network.calls.filter((row) => row.url === busy).length, 1);
  const report = await cli('run', 'report', '--run', runId);
  assert.equal(report.code, 0);
  assert.equal(report.value.originalEvidence.citations[0].coverage.page, 2);
  assert.equal(report.value.originalEvidence.citations[0].classification, 'original-read');
});

test('public read scope and provider, data and cost approvals remain explicit at CLI admission', async (t) => {
  const { submit } = await setup(t, { enabled: false });
  assert.equal((await submit('missing-source')).error.error, 'CLI_REQUIRED_OPTION');
  assert.equal(
    (await submit('conflict', '--manifest', '0'.repeat(64), ...readOptions)).error.error,
    'CLI_SOURCE_SCOPE_CONFLICT'
  );
  assert.equal(
    (await submit('disabled', ...readOptions)).error.error,
    'CLI_PUBLIC_EVIDENCE_NOT_ENABLED'
  );
  const { submit: enabled } = await setup(t);
  assert.equal(
    (await enabled('missing-approvals', '--approve-public-fetch')).error.error,
    'PROJECT_LIVE_APPROVAL_REQUIRED'
  );
});

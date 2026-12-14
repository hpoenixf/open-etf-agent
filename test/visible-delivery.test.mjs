import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import * as project from '../src/research-project/project.mts';
import { importProjectSources } from '../src/research-project/sources.mts';
import { runResearchCli } from '../src/research-project/cli.mts';
const text = 'Readable original report <script>alert("x")</script> & evidence.';
const call = (id, name, args) => ({ kind: 'calls', calls: [{ id, name, arguments: args }] });
async function fixture(t, degraded = false, empty = false) {
  await mkdir('test-output', { recursive: true });
  const projectDir = await mkdtemp(resolve('test-output/visible-delivery-'));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  await project.createResearchProject({
    directory: projectDir,
    config: {
      schemaVersion: 'research-project@1',
      gateway: {
        mode: 'live',
        provider: 'synthetic',
        protocol: 'chat-completions',
        model: 'synthetic',
        endpoint: 'https://example.invalid/v1/chat/completions',
        apiKeyEnv: 'VISIBLE_TEST_KEY'
      },
      capabilities: ['report']
    }
  });
  const f = join(projectDir, 'source.md');
  await writeFile(f, 'Synthetic original evidence.');
  const sources = await importProjectSources({ projectDir, files: [f] });
  const req = {
    projectDir,
    runId: 'visible',
    question: 'Read and save.',
    sourceManifestSha256: sources.manifestSha256,
    reportDelivery: 'artifact-required@1',
    authorization: { providerApproved: true, dataApproved: true, costApproved: true }
  };
  await project.submitResearchTask(req);
  let calls = 0;
  await project.workResearchTask({
    ...req,
    apiKey: 'synthetic-placeholder',
    fetchImpl: async (url, options) => {
      calls++;
      const rs = JSON.parse(options.body)
        .messages.filter((m) => m.role === 'tool')
        .map((m) => JSON.parse(m.content).value);
      const proposal = empty
        ? call('invalid', 'read_result', { resultRef: 'artifact:sha256:' + '0'.repeat(64) })
        : calls === 1
          ? call('read', 'read_page', { documentId: sources.catalog.documents[0].id, page: 1 })
          : calls === 2
            ? call('save', 'save_report', {
                text: degraded ? text + ' Unverified [C1].' : text,
                sourceIds: [rs[0].sourceId]
              })
            : call('wrong-ref', 'read_result', { resultRef: rs[1].artifactId });
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: 'assistant',
                content: null,
                tool_calls: proposal.calls.map((c) => ({
                  id: c.id,
                  type: 'function',
                  function: { name: c.name, arguments: JSON.stringify(c.arguments) }
                }))
              },
              finish_reason: 'tool_calls'
            }
          ]
        }),
        { status: 200 }
      );
    }
  });
  return req;
}
async function cli(args) {
  let stdout = '',
    stderr = '';
  const code = await runResearchCli(args, {
    stdout: { write: (s) => (stdout += s) },
    stderr: { write: (s) => (stderr += s) }
  });
  return { code, stderr, value: stdout ? JSON.parse(stdout) : null };
}
async function reader(t, req) {
  const child = spawn(
    process.execPath,
    [
      resolve('src/research-cli.mjs'),
      'run',
      'serve',
      '--project',
      req.projectDir,
      '--run',
      req.runId
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );
  const lines = createInterface({ input: child.stdout });
  let error = '';
  child.stderr.on('data', (x) => (error += x));
  const timer = setTimeout(() => child.kill('SIGKILL'), 10000);
  const first = await Promise.race([
    once(lines, 'line').then(([s]) => JSON.parse(s)),
    once(child, 'exit').then(() => {
      throw Error('Reader exited: ' + error);
    })
  ]);
  t.after(async () => {
    clearTimeout(timer);
    lines.close();
    if (child.exitCode === null) {
      const ended = once(child, 'exit');
      child.kill('SIGTERM');
      await ended;
    }
  });
  return first.origin;
}
test('saved report stays visible in default work/report and HTTP homepage after later typed-reference rejection', async (t) => {
  const req = await fixture(t),
    before = await project.inspectResearchTask(req);
  assert.equal(before.run.status, 'failed');
  assert.equal(before.run.snapshot.code, 'TOOL_REJECTED');
  const view = await project.readResearchOutput(req);
  assert.match(view.report.text, /Readable original report/);
  assert.match(view.deliveryWarning, /TOOL_REJECTED/);
  assert.match(view.deliveryWarning, /保留/);
  assert.equal(view.code, 'TOOL_REJECTED');
  process.env.VISIBLE_TEST_KEY = 'synthetic-placeholder';
  const fetch = globalThis.fetch;
  globalThis.fetch = () => assert.fail('Terminal read must not dispatch');
  let worked;
  try {
    worked = await cli(['run', 'work', '--project', req.projectDir, '--run', req.runId]);
  } finally {
    globalThis.fetch = fetch;
    delete process.env.VISIBLE_TEST_KEY;
  }
  assert.equal(worked.code, 0, worked.stderr);
  assert.equal(worked.value.run.status, 'failed');
  assert.equal(worked.value.output.report.text, view.report.text);
  assert.equal(worked.value.output.deliveryWarning, view.deliveryWarning);
  const report = await cli(['run', 'report', '--project', req.projectDir, '--run', req.runId]);
  assert.equal(report.value.deliveryWarning, view.deliveryWarning);
  const origin = await reader(t, req),
    res = await fetch(origin),
    html = await res.text();
  assert.equal(res.status, 200);
  assert.match(html, /Readable original report/);
  assert.match(html, /&lt;script&gt;/);
  assert.ok(!html.includes('<script>'));
  assert.match(html, /TOOL_REJECTED/);
  assert.match(html, /保留/);
  assert.match(res.headers.get('content-security-policy'), /default-src 'none'/);
  const download = await fetch(origin + '/artifacts/' + view.report.artifactId);
  assert.equal(await download.text(), view.report.text);
  assert.match(download.headers.get('content-disposition'), /attachment/);
  const after = await project.inspectResearchTask(req);
  assert.deepEqual(after.run.snapshot, before.run.snapshot);
  assert.equal(after.run.status, 'failed');
});
test('genuine citation degradation remains readable with its original unverified markers and no invented report', async (t) => {
  const req = await fixture(t, true),
    view = await project.readResearchOutput(req);
  assert.equal(view.kind, 'degraded-answer');
  assert.equal(view.report, null);
  assert.equal(view.status, 'failed');
  assert.equal(view.code, 'REPORT_ARTIFACT_REQUIRED');
  assert.ok(view.answer.markers.some((m) => m.marker === '[C1]' && m.status === 'unverified'));
  assert.ok(view.answer.warning);
  process.env.VISIBLE_TEST_KEY = 'synthetic-placeholder';
  let work;
  try {
    work = await cli(['run', 'work', '--project', req.projectDir, '--run', req.runId]);
  } finally {
    delete process.env.VISIBLE_TEST_KEY;
  }
  assert.equal(work.code, 0, work.stderr);
  assert.equal(work.value.output.answer.text, view.answer.text);
  assert.equal(work.value.output.report, null);
  const origin = await reader(t, req),
    res = await fetch(origin),
    html = await res.text();
  assert.equal(res.status, 200);
  assert.match(html, /Readable original report/);
  assert.match(html, /unverified/);
  assert.match(html, /REPORT_ARTIFACT_REQUIRED/);
  assert.ok(!html.includes('<script>'));
  assert.match(html, /&lt;script&gt;/);
});
test('mutable convenience report cannot replace verified immutable artifact body', async (t) => {
  const req = await fixture(t),
    view = await project.readResearchOutput(req);
  await writeFile(join(view.directory, 'report.md'), 'tampered visible file');
  const reread = await project.readResearchOutput(req);
  assert.equal(
    reread.report.text,
    view.report.text,
    'Immutable Artifact remains owner, mutable convenience file is not the body'
  );
});
test('no persisted output preserves original failure and explicitly reports no readable delivery without inventing text', async (t) => {
  const req = await fixture(t, false, true),
    before = await project.inspectResearchTask(req);
  assert.equal(before.run.status, 'failed');
  assert.equal(before.run.snapshot.code, 'TOOL_REJECTED');
  process.env.VISIBLE_TEST_KEY = 'synthetic-placeholder';
  const fetch = globalThis.fetch;
  globalThis.fetch = () => assert.fail('No replay');
  let work;
  try {
    work = await cli(['run', 'work', '--project', req.projectDir, '--run', req.runId]);
  } finally {
    globalThis.fetch = fetch;
    delete process.env.VISIBLE_TEST_KEY;
  }
  assert.equal(work.code, 0, work.stderr);
  assert.equal(work.value.run.status, 'failed');
  assert.equal(work.value.code, 'TOOL_REJECTED');
  assert.equal(work.value.output.kind, 'unavailable');
  assert.equal(work.value.output.report, null);
  assert.equal(work.value.output.answer, null);
  assert.match(work.value.output.deliveryWarning, /尚无可读交付/);
  assert.equal(work.value.output.error, 'PROJECT_REPORT_NOT_READY');
});
import { startReader } from '../src/reader/server.mts';
test('inline report refuses a changed projection rather than rendering unverified body', async (t) => {
  const req = await fixture(t),
    view = await project.readResearchOutput(req);
  const reader = await startReader({
    directory: view.directory,
    readOutput: async () => ({ ...view, report: { ...view.report, text: 'forged replacement' } })
  });
  t.after(() => reader.close());
  const r = await fetch(reader.origin);
  assert.equal(r.status, 404);
  assert.ok(!(await r.text()).includes('forged replacement'));
});

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { workResearchTask } from '../src/research-project/project.mts';
import { loadProjectSources } from '../src/research-project/sources.mts';
import { validateFrozenResearchMethod } from '../src/research-suite/template-store.mts';

const exec = promisify(execFile);
const cli =
  (file) =>
  async (...args) => {
    const { stdout } = await exec(process.execPath, [file, ...args], {
      timeout: 30000,
      maxBuffer: 4194304
    });
    return JSON.parse(stdout);
  };
const run = cli('src/research-cli.mjs');
const template = cli('src/research-suite/template-cli.mjs');
const files = 'fixtures/etf-compare/issuer-pair.json';
const question = 'fixtures/etf-compare/issuer-question.txt';
const method = 'fixtures/etf-compare/issuer-method.json';
const input = 'fixtures/etf-compare/issuer-method-input.json';
const fixture = { mode: 'fixture', provider: 'test', protocol: 'fixture@1', model: 'fixture' };
const failure = (code) => (error) => {
  assert.equal(JSON.parse(error.stderr).error, code);
  return true;
};

async function project(t, capabilities = ['report'], gateway = fixture) {
  await mkdir('test-output', { recursive: true });
  const folder = await mkdtemp(resolve('test-output/method-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const projectDir = join(folder, 'project');
  const config = join(folder, 'project.json');
  const location = ['--project', projectDir];
  await writeFile(
    config,
    JSON.stringify({ schemaVersion: 'research-project@1', gateway, capabilities })
  );
  await run('project', 'init', ...location, '--config', config);
  const { manifestSha256 } = await run('source', 'import', ...location, '--files', files);
  const select = ['--id', 'issuer'];
  await template('create', ...location, ...select, '--file', method);
  const preview = await template('preview', ...location, ...select, '--values', input);
  const path = join(folder, 'preview.json');
  await writeFile(path, JSON.stringify(preview));
  const submit = (id, source = path, digest = preview.sha256, manifest = manifestSha256) =>
    template(
      'submit',
      ...location,
      '--run',
      id,
      '--manifest',
      manifest,
      '--preview',
      source,
      '--confirm-preview',
      digest,
      '--as-method'
    );
  const inspect = (id) => run('run', 'inspect', ...location, '--run', id);
  return { folder, projectDir, location, manifestSha256, select, preview, path, submit, inspect };
}

test('method preview is project-local, revision-bound and preserved on cold replay after edit, disabling or removal', async (t) => {
  const { folder, projectDir, location, manifestSha256, select, preview, path, submit, inspect } =
    await project(t);
  const original = await submit('selected');
  assert.equal(original.sourceManifestSha256, manifestSha256);
  assert.equal(original.question, preview.question);
  assert.deepEqual(original.researchMethod, {
    schemaVersion: 'research-template-method@1',
    id: 'issuer',
    revision: 1,
    templateSha256: preview.templateSha256,
    previewSha256: preview.sha256
  });
  const initial = await inspect('selected');
  assert.deepEqual(initial.researchMethod, original.researchMethod);
  assert.equal(initial.run.rootUsage.model, 0);
  assert.ok(!initial.run.parentRunId);
  const edited = join(folder, 'edited.json');
  await writeFile(
    edited,
    JSON.stringify({
      ...JSON.parse(await readFile(method, 'utf8')),
      description: 'Replace only the description, not the rendered question.'
    })
  );
  await template('edit', ...location, ...select, '--revision', '1', '--file', edited);
  await assert.rejects(submit('stale'), failure('TEMPLATE_METHOD_STALE'));
  assert.deepEqual(await submit('selected'), original);
  const updated = await template('preview', ...location, ...select, '--values', input);
  assert.equal(updated.question, preview.question);
  const updatedPath = join(folder, 'next.json');
  await writeFile(updatedPath, JSON.stringify(updated));
  await assert.rejects(
    submit('selected', updatedPath, updated.sha256),
    failure('PROJECT_TASK_ALREADY_DEFINED')
  );
  await template('disable', ...location, ...select, '--revision', '2');
  await assert.rejects(
    submit('disabled', updatedPath, updated.sha256),
    failure('TEMPLATE_DISABLED')
  );
  assert.deepEqual(await submit('selected'), original);
  await rename(join(projectDir, 'research-templates'), join(folder, 'unmounted'));
  await rename(join(projectDir, 'research-template-previews'), join(folder, 'removed-previews'));
  assert.deepEqual(await submit('selected'), original);
  assert.deepEqual((await inspect('selected')).researchMethod, original.researchMethod);
  await assert.rejects(submit('removed', path, preview.sha256));
});

test('the ordinary template CLI refuses cross-project previews, tampering, delegated authority and missing live approvals', async (t) => {
  const [a, b] = await Promise.all([project(t), project(t)]);
  await assert.rejects(
    b.submit('foreign', a.path, a.preview.sha256),
    failure('TEMPLATE_PREVIEW_CHANGED')
  );
  await assert.rejects(
    a.submit('wrong', a.path, '0'.repeat(64)),
    failure('TEMPLATE_PREVIEW_CONFIRMATION_REQUIRED')
  );
  await assert.rejects(
    a.submit('sourcefree', a.path, a.preview.sha256, 'none'),
    failure('PROJECT_NO_SOURCES')
  );
  await writeFile(a.path, JSON.stringify({ ...a.preview, question: 'changed' }));
  await assert.rejects(a.submit('changed'), failure('TEMPLATE_PREVIEW_CHANGED'));
  const child = await project(t, ['report', 'child']);
  await assert.rejects(child.submit('delegated'), failure('TEMPLATE_METHOD_SCOPE'));
  const live = await project(t, ['report'], {
    mode: 'live',
    provider: 'example',
    protocol: 'chat-completions',
    model: 'declared',
    endpoint: 'https://example.invalid/v1/chat/completions',
    apiKeyEnv: 'RESEARCH_API_KEY'
  });
  await assert.rejects(live.submit('approval'), failure('PROJECT_LIVE_APPROVAL_REQUIRED'));
});

test('same fixed issuer pair, with and without a method: only the main question changes; the scripted transport measures no model-quality gain', async (t) => {
  const { folder, projectDir, location, manifestSha256, preview, submit, inspect } =
    await project(t);
  const raw = await readFile(question, 'utf8');
  assert.equal(preview.parameters.question, raw);
  assert.ok(preview.question.startsWith(raw));
  const { catalog } = await loadProjectSources({ projectDir, manifestSha256 });
  const saved = [];
  for (const runId of ['control', 'method']) {
    const selected = runId === 'method';
    const start = performance.now();
    if (selected) await submit(runId);
    else
      await run(
        'run',
        'submit',
        ...location,
        '--run',
        runId,
        '--question',
        question,
        '--manifest',
        manifestSha256,
        '--report-delivery',
        'artifact-required@1'
      );
    const before = await inspect(runId);
    assert.equal(before.run.rootUsage.model, 0);
    assert.equal(Boolean(before.researchMethod), selected);
    assert.equal(before.sourceManifestSha256, manifestSha256);
    // Execution and receipt readback must not reopen a retired catalog.
    if (selected) await rename(join(projectDir, 'research-templates'), join(folder, 'retired'));
    let calls = 0;
    const { run: finished } = await workResearchTask({
      projectDir,
      runId,
      gateway: {
        mode: 'fixture',
        async next({ messages }) {
          if (!calls) {
            assert.equal(JSON.stringify(messages).includes('issuer-evidence method'), selected);
            assert.equal(JSON.stringify(messages).includes('Compare the two synthetic ETFs'), true);
          }
          calls++;
          const results = messages.filter((m) => m.role === 'tool').map((m) => m.result.value);
          const ids = results.filter((v) => v?.sourceId).map((v) => v.sourceId);
          const call = (id, name, args) => ({
            kind: 'calls',
            calls: [{ id, name, arguments: args }],
            usage: null
          });
          if (ids.length < 2)
            return call('read' + ids.length, 'read_page', {
              documentId: catalog.documents[ids.length].id,
              page: 1
            });
          if (!results.some((v) => v?.path === 'report.md'))
            return call('save', 'save_report', {
              text: 'Synthetic issuer sheets [1] [2].',
              sourceIds: ids
            });
          return { kind: 'final', text: 'Report saved.', usage: null };
        }
      }
    });
    assert.equal(finished.status, 'completed');
    assert.equal(finished.rootUsage.model, calls);
    assert.equal(calls, 4);
    const after = await inspect(runId);
    if (selected) {
      const replay = await submit(runId);
      assert.equal(replay.status, 'completed');
      assert.deepEqual(replay.researchMethod, before.researchMethod);
      assert.equal((await inspect(runId)).run.rootUsage.model, calls);
    }
    assert.deepEqual(after.researchMethod, before.researchMethod);
    assert.ok(!after.run.parentRunId);
    const projection = await run(
      'report',
      'compare-etf',
      ...location,
      '--run',
      runId,
      '--start',
      '2026-10-01',
      '--as-of',
      '2026-10-30'
    );
    saved.push(projection);
    t.diagnostic(
      runId +
        ': ' +
        Math.round(performance.now() - start) +
        'ms; 0 selection calls, ' +
        calls +
        ' scripted calls, ' +
        projection.citations.length +
        ' primary pages.'
    );
  }
  assert.deepEqual(saved[0].comparison, saved[1].comparison);
  assert.equal(saved[0].citations.length, 2);
  assert.equal(saved[1].citations.length, 2);
});

test('an ordinary research method cannot bind to a selected visual PDF page', () => {
  const ordinary = {
    sourceManifestSha256: 'a'.repeat(64),
    reportDelivery: 'artifact-required@1',
    config: { capabilities: ['pdf', 'report'] },
    researchMethod: {
      schemaVersion: 'research-template-method@1',
      id: 'issuer',
      revision: 1,
      templateSha256: 'b'.repeat(64),
      previewSha256: 'c'.repeat(64)
    }
  };
  assert.doesNotThrow(() => validateFrozenResearchMethod(ordinary));
  assert.throws(
    () => validateFrozenResearchMethod({ ...ordinary, visualPdf: { page: 2 } }),
    /TEMPLATE_METHOD_SCOPE/
  );
});

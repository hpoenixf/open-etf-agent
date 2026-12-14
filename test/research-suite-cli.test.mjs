import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, rm, writeFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  createResearchProject,
  inspectResearchTask,
  workResearchTask,
  submitResearchTask
} from '../src/research-project/project.mts';
import { importProjectSources } from '../src/research-project/sources.mts';
const exec = promisify(execFile);
async function newDirectory(t) {
  await mkdir('test-output', { recursive: true });
  const path = await mkdtemp(resolve('test-output/suite-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}
async function cli(file, ...args) {
  const child = await exec(process.execPath, [file, ...args], {
    timeout: 30000,
    maxBuffer: 8 * 1024 * 1024
  });
  return JSON.parse(child.stdout);
}
const tpl = (...a) => cli('src/research-suite/template-cli.mjs', ...a);
const workbench = (...a) => cli('src/research-suite/workbench-cli.mjs', ...a);
test('CLI template preview → normal research Run → published report survives organization and a cold CLI read', async (t) => {
  const project = await newDirectory(t);
  await createResearchProject({
    directory: project,
    config: {
      schemaVersion: 'research-project@1',
      gateway: { mode: 'fixture', provider: 'test', protocol: 'fixture@1', model: 'fixture' },
      capabilities: ['report']
    }
  });
  const file = join(project, 'synthetic.md');
  await writeFile(file, 'Synthetic fees: Alpha is 0.20% and Beta is 0.35%.');
  const bundle = await importProjectSources({ projectDir: project, files: [file] });
  const location = ['--project', project];
  const seeded = await tpl('examples', ...location);
  assert.equal(seeded.items.length, 2);
  const preview = await tpl(
    'preview',
    ...location,
    '--id',
    'etf-comparison',
    '--values',
    'fixtures/research-template-values.json'
  );
  assert.match(preview.question, /0.20%/);
  assert.deepEqual(await readdir(join(project, 'tasks')), []);
  const frozen = join(project, 'preview.json');
  await writeFile(frozen, JSON.stringify(preview));
  const admit = (run, digest) =>
    tpl(
      'submit',
      ...location,
      '--run',
      run,
      '--manifest',
      bundle.manifestSha256,
      '--preview',
      frozen,
      '--confirm-preview',
      digest
    );
  await assert.rejects(admit('bad', 'wrong'), (e) =>
    e.stderr.includes('TEMPLATE_PREVIEW_CONFIRMATION_REQUIRED')
  );
  const runId = 'research-template-cli',
    submitted = await admit(runId, preview.sha256);
  assert.equal(submitted.question, preview.question);
  const gateway = {
    mode: 'fixture',
    async next({ messages }) {
      const out = messages.filter((m) => m.role === 'tool').map((m) => m.result.value);
      const call = (id, name, args) => ({
        kind: 'calls',
        calls: [{ id, name, arguments: args }],
        usage: null
      });
      if (!out.some((r) => r?.sourceId))
        return call('read', 'read_page', { documentId: bundle.catalog.documents[0].id, page: 1 });
      if (!out.some((r) => r?.path === 'report.md'))
        return call('save', 'save_report', {
          text: '# Synthetic comparison\nAnnual fee: 0.20%',
          sourceIds: [out.find((r) => r?.sourceId).sourceId]
        });
      return { kind: 'final', text: 'Completed.', usage: null };
    }
  };
  const run = await workResearchTask({ projectDir: project, runId, gateway });
  assert.equal(run.run.status, 'completed');
  const before = await workbench('read', ...location, '--run', runId);
  assert.match(before.text, /Annual fee: 0.20%/);
  assert.match(before.reportSha256, /^[a-f0-9]{64}$/);
  const page = await workbench('list', ...location, '--query', 'Annual fee', '--searchIn', 'body');
  assert.deepEqual(
    page.items.map((i) => i.runId),
    [runId]
  );
  const patch = (revision) =>
    workbench(
      'organize',
      ...location,
      '--run',
      runId,
      '--revision',
      revision,
      '--patch',
      JSON.stringify({ tags: ['ETF'], pinned: true, archived: true })
    );
  assert.equal((await patch('0')).revision, 1);
  await assert.rejects(patch('0'), (e) => e.stderr.includes('WORKBENCH_REVISION_CONFLICT'));
  assert.equal((await workbench('list', ...location)).total, 0);
  const visible = await workbench('list', ...location, '--archived', 'all', '--tag', 'ETF');
  assert.equal(visible.items[0].pinned, true);
  const cold = await workbench('read', ...location, '--run', runId);
  assert.equal(cold.text, before.text);
  assert.equal(cold.reportSha256, before.reportSha256);
  await tpl('disable', ...location, '--id', 'etf-comparison', '--revision', '1');
  await assert.rejects(admit('disabled', preview.sha256), (e) =>
    e.stderr.includes('TEMPLATE_DISABLED')
  );
  assert.equal(
    (await inspectResearchTask({ projectDir: project, runId })).definition.question,
    preview.question
  );
});
test('workbench reads the already published text when research pauses before a final answer', async (t) => {
  const dir = await newDirectory(t),
    project = join(dir, 'project');
  const rec = (...a) => cli('src/research-recovery-cli.mjs', ...a);
  const initialized = await rec('demo', 'init', '--project', project);
  await rec('demo', 'work', '--project', project, '--stop-after-part', '1');
  const partial = await rec('output', '--project', project, '--run', initialized.runId);
  assert.equal(partial.delivery.parts.length, 1);
  const result = await workbench('read', '--project', project, '--run', initialized.runId);
  assert.equal(result.text, partial.delivery.parts[0].content.text);
  assert.equal(result.readable, true);
  assert.equal(result.reportSha256, null);
});

test('CLI cursor preserves the first-page run set across writes and rejects malformed payloads', async (t) => {
  const project = await newDirectory(t);
  const config = {
    schemaVersion: 'research-project@1',
    gateway: { mode: 'fixture', provider: 'test', protocol: 'fixture@1', model: 'fixture' },
    capabilities: ['report']
  };
  await createResearchProject({ directory: project, config });
  const file = join(project, 'inputs.md');
  await writeFile(file, 'Synthetic inputs for the paginated list.');
  const bundle = await importProjectSources({ projectDir: project, files: [file] });
  const put = (runId) =>
    submitResearchTask({
      projectDir: project,
      runId,
      question: 'Search fixture ' + runId,
      sourceManifestSha256: bundle.manifestSha256
    });
  const location = ['--project', project];
  await put('first');
  await put('second');
  const first = await workbench('list', ...location, '--limit', '1');
  assert.equal(first.total, 2);
  assert.ok(first.nextCursor);
  await put('third');
  const next = await workbench('list', ...location, '--limit', '1', '--cursor', first.nextCursor);
  assert.deepEqual(
    new Set([first.items[0].runId, next.items[0].runId]),
    new Set(['first', 'second'])
  );
  assert.equal(next.nextCursor, null);
  const refreshed = await workbench('list', ...location);
  assert.equal(refreshed.total, 3);
  const invalid = Buffer.from('null').toString('base64url');
  await assert.rejects(workbench('list', ...location, '--cursor', invalid), (e) =>
    e.stderr.includes('WORKBENCH_CURSOR_INVALID')
  );
});

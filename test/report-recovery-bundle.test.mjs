import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile
} from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { openArtifactStore } from '../src/artifacts/store.mts';
import { sha256 } from '../src/artifacts/source.mts';
import {
  createResearchProject,
  readResearchOutput,
  submitResearchTask,
  workResearchTask
} from '../src/research-project/project.mts';
import { importProjectSources } from '../src/research-project/sources.mts';
import { acquireProjectWebSources } from '../src/web/acquisition.mts';
import { mockWebNetwork } from './fixtures/web-network.mjs';

const cli = resolve('src/report-bundle-cli.mjs');
function run(args, cwd, offline = true) {
  return execFileSync(
    process.execPath,
    [...(offline ? ['--permission', '--allow-fs-read=*'] : []), cli, ...args],
    { encoding: 'utf8', cwd, env: {}, stdio: ['ignore', 'pipe', 'pipe'] }
  );
}
function rejected(args, cwd, code) {
  assert.throws(() => run(args, cwd, args[0] === 'recover'), {
    status: 1,
    stderr: new RegExp(code)
  });
}
const url = 'https://publisher.example/notice';
const chart =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><text>public sample</text></svg>';
const csvRows = [
  ['public', 'value'],
  ['A', '12']
];
const calls = (id, name, args) => ({ kind: 'calls', calls: [{ id, name, arguments: args }] });
async function fixture(t) {
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp(resolve('test-output/portable-recovery-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const projectDir = join(root, 'origin');
  await createResearchProject({
    directory: projectDir,
    config: {
      schemaVersion: 'research-project@1',
      gateway: { mode: 'fixture', provider: 'test', protocol: 'fixture@1', model: 'recovery' },
      capabilities: ['report', 'pdf']
    }
  });
  return { root, projectDir };
}

async function publish({ projectDir, runId, manifest, doc, withPdf = false }) {
  let requests = 0;
  const req = {
    projectDir,
    runId,
    question: 'EXCLUDED_PRIVATE_FIXTURE_QUESTION',
    sourceManifestSha256: manifest
  };
  await submitResearchTask(req);
  const work = await workResearchTask({
    ...req,
    gateway: {
      mode: 'fixture',
      async next({ messages }) {
        requests++;
        const observed = messages.filter((m) => m.role === 'tool').map((m) => m.result.value);
        if (!observed.length)
          return calls('source-1', 'read_page', { documentId: doc.id, page: 1 });
        if (withPdf && observed.length === 1) return calls('pdf-1', 'read_pdf_page', { page: 1 });
        if (observed.length === (withPdf ? 2 : 1)) {
          const directories = await readdir(join(projectDir, 'outputs'));
          assert.equal(directories.length, 1);
          const attachments = await openArtifactStore({
            directory: join(projectDir, 'outputs', directories[0])
          });
          const csv = await attachments.put({ format: 'csv', content: csvRows });
          const svg = await attachments.put({ format: 'svg', content: chart });
          return calls('save', 'save_report', {
            text:
              '# Public synthetic research\n\nEvidence [1]' + (withPdf ? ' and [2]' : '') + '.\n',
            sourceIds: observed.map((s) => s.sourceId),
            attachmentIds: [csv.artifactId, svg.artifactId]
          });
        }
        return { kind: 'final', text: 'EXCLUDED_FINAL_NOT_THE_DELIVERED_REPORT' };
      }
    }
  });
  assert.equal(work.run.status, 'completed', work.run.snapshot.code);
  const out = await readResearchOutput(req);
  assert.equal(out.publicationStatus, 'published');
  return { out, calls: () => requests };
}
function exportArgs(f, runId, out, path) {
  return [
    'export-recovery',
    '--project',
    f.projectDir,
    '--run',
    runId,
    '--review-body',
    out.report.sha256,
    '--revision',
    out.revision.revisionId,
    '--out',
    path
  ];
}
test('selected published result cold recovery preserves canonical bytes, citations and typed PDF/CSV/chart attachments', async (t) => {
  const f = await fixture(t);
  const sample = JSON.parse(await readFile('fixtures/local-pdf.json', 'utf8')).documents.text;
  const pdfBytes = Buffer.from(sample.base64, 'base64'),
    pdfPath = join(f.root, 'public-example.pdf');
  await writeFile(pdfPath, pdfBytes);
  const base = await importProjectSources({ projectDir: f.projectDir, files: [pdfPath] });
  const net = mockWebNetwork(t, {
    routes: {
      'https://publisher.example/robots.txt': { status: 404 },
      [url]: { body: 'Verified public synthetic source.' }
    }
  });
  const acquired = await acquireProjectWebSources({
    projectDir: f.projectDir,
    acquisitionId: 'authority',
    urls: [url],
    baseManifestSha256: base.manifestSha256,
    approvePublicFetch: true
  });
  const runId = 'approved-portfolio-example';
  const { out, calls } = await publish({
    projectDir: f.projectDir,
    runId,
    manifest: acquired.manifestSha256,
    doc: acquired.catalog.documents[0],
    withPdf: true
  });
  const networkCount = net.calls.length,
    requestCount = calls();
  const file = join(f.root, 'bundle.json');
  const args = exportArgs(f, runId, out, file);
  const wrong = [...args];
  wrong[wrong.indexOf('--review-body') + 1] = '0'.repeat(64);
  rejected(wrong, f.root, 'RECOVERY_IDENTITY_MISMATCH');
  assert.deepEqual((await readdir(f.root)).sort(), ['origin', 'public-example.pdf']);
  const exported = JSON.parse(run(args, f.root, false));
  assert.equal((await stat(file)).mode & 0o077, 0);
  rejected(args, f.root, 'EEXIST');
  const raw = await readFile(file, 'utf8');
  assert.doesNotMatch(
    raw,
    /EXCLUDED_PRIVATE_FIXTURE_QUESTION|EXCLUDED_FINAL_NOT_THE_DELIVERED_REPORT|bindingHash|receiptId|sourceManifestSha256|authorization|apiKeyEnv/
  );
  const recoveredDir = join(f.root, 'target');
  await mkdir(recoveredDir);
  const copy = join(recoveredDir, 'only-bundle.json');
  await copyFile(file, copy);
  await rm(f.projectDir, { recursive: true });
  // Unrelated configuration in a fresh workspace must not govern the old result.
  await writeFile(join(recoveredDir, 'project.json'), '{"config":{"gateway":"different"}}\n');
  const rec = [
    'recover',
    '--bundle',
    copy,
    '--expect-manifest',
    exported.manifestSha256,
    '--revision',
    exported.revisionId
  ];
  const cold = run(rec, recoveredDir);
  assert.equal(run(rec, recoveredDir), cold);
  const saved = JSON.parse(cold);
  assert.equal(saved.body.text, out.report.text);
  assert.equal(saved.body.sha256, out.report.sha256);
  assert.equal(saved.revisionId, out.revision.revisionId);
  assert.deepEqual(saved.citations, out.revision.sources);
  assert.deepEqual(saved.artifacts.map((a) => a.format).sort(), [
    'csv',
    'markdown',
    'pdf',
    'svg',
    'web-original'
  ]);
  for (const [format, expected] of [
    ['pdf', pdfBytes],
    ['csv', Buffer.from('public,value\r\nA,12\r\n')],
    ['svg', Buffer.from(chart)],
    ['web-original', Buffer.from('Verified public synthetic source.')]
  ]) {
    const artifact = saved.artifacts.find((a) => a.format === format);
    const member = JSON.parse(run([...rec, '--artifact', artifact.id], recoveredDir)).artifact;
    assert.deepEqual(Buffer.from(member.base64, 'base64'), expected);
    assert.equal(artifact.sha256, sha256(expected));
  }
  assert.equal(net.calls.length, networkCount);
  assert.equal(calls(), requestCount);
  assert.deepEqual((await readdir(recoveredDir)).sort(), ['only-bundle.json', 'project.json']);

  rejected(
    ['recover', '--bundle', copy, '--revision', exported.revisionId],
    recoveredDir,
    'RECOVERY_AUTHORIZATION_REQUIRED'
  );
  const bad = [...rec];
  bad[bad.indexOf('--revision') + 1] = 'revision:sha256:' + '2'.repeat(64);
  rejected(bad, recoveredDir, 'RECOVERY_IDENTITY_MISMATCH');
  const forged = JSON.parse(raw);
  forged.artifacts.find((a) => a.format === 'pdf').base64 =
    Buffer.from('forged').toString('base64');
  const forgedBytes = JSON.stringify(forged) + '\n';
  await writeFile(copy, forgedBytes);
  rejected(rec, recoveredDir, 'RECOVERY_CONTENT_MISMATCH');
  bad[bad.indexOf('--expect-manifest') + 1] = sha256(forgedBytes);
  bad[bad.indexOf('--revision') + 1] = exported.revisionId;
  rejected(bad, recoveredDir, 'RECOVERY_CONTENT_MISMATCH');
  await rm(copy);
  await symlink(file, copy);
  rejected(rec, recoveredDir, 'RECOVERY_BUNDLE_INVALID');
});

test('private local citations and incomplete runs refuse export without creating a bundle', async (t) => {
  const f = await fixture(t),
    file = join(f.root, 'private.txt');
  await writeFile(file, 'PRIVATE_HOLDINGS_FIXTURE_ONLY');
  const imported = await importProjectSources({ projectDir: f.projectDir, files: [file] });
  const runId = 'private-local';
  const { out } = await publish({
    projectDir: f.projectDir,
    runId,
    manifest: imported.manifestSha256,
    doc: imported.catalog.documents[0]
  });
  const target = join(f.root, 'must-not-exist.json');
  rejected(exportArgs(f, runId, out, target), f.root, 'RECOVERY_PUBLIC_SOURCE_REQUIRED');
  await assert.rejects(stat(target), { code: 'ENOENT' });
  const pending = 'pending-task';
  await submitResearchTask({
    projectDir: f.projectDir,
    runId: pending,
    question: 'not worked',
    sourceManifestSha256: imported.manifestSha256
  });
  rejected(
    exportArgs(f, pending, out, target),
    f.root,
    'RECOVERY_COMPLETED_PUBLIC_RESULT_REQUIRED'
  );
  await assert.rejects(stat(target), { code: 'ENOENT' });
});

import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, cp, readFile, writeFile, readdir, rm, symlink, link, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { createWorkspaceBackupDemo } from '../src/workspace-backup-demo.mjs';
import { readResearchOutput, readResearchReport, workResearchTask, inspectResearchTask } from '../src/research-project.mjs';
import { openArtifactStore } from '../src/artifacts.mjs';
import { readOwnerChartViews } from '../src/financial-chart-owner.mjs';
import { deliveryCanonical } from '../src/research-delivery-parts.mjs';
import { sha256 } from '../src/source.mjs';
import { exportResearchWorkspace, verifyResearchWorkspaceBackup, previewResearchWorkspaceImport, restoreResearchWorkspaceBackup,
  readImportedResearchOutput, WORKSPACE_BACKUP_MARKER, WORKSPACE_BACKUP_EXCLUSIONS } from '../src/workspace-backup.mjs';

const execute = promisify(execFile), cli = resolve('src/workspace-backup-cli.mjs');
let root, demo, bundle, exported;
before(async () => {
  root = await mkdtemp(join(tmpdir(), 'workspace-backup-test-'));
  demo = await createWorkspaceBackupDemo({ projectDir: join(root, 'source') });
  bundle = join(root, 'bundle');
  exported = await exportResearchWorkspace({ projectDir: demo.projectDir, directory: bundle });
});
after(async () => { await rm(root, { recursive: true, force: true }); });
const code = expected => error => error.code === expected;
const json = value => Buffer.from(deliveryCanonical(value) + '\n');
async function scratch(t) {
  const path = await mkdtemp(join(root, 'case-'));
  t.after(() => rm(path, { recursive: true, force: true })); return path;
}
async function command(...args) {
  const result = await execute(process.execPath, [cli, ...args], { maxBuffer: 8 * 1024 * 1024 });
  assert.equal(result.stderr, ''); return JSON.parse(result.stdout);
}
async function restore(path, directory = bundle) {
  const preview = await previewResearchWorkspaceImport({ directory, projectDir: path });
  return restoreResearchWorkspaceBackup({ directory, projectDir: path, expectedPreview: preview.previewId });
}
async function allFiles(directory, prefix = '') {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = prefix ? prefix + '/' + entry.name : entry.name;
    if (entry.isDirectory()) files.push(...await allFiles(join(directory, entry.name), path));
    else files.push(path);
  }
  return files.sort();
}
async function rewriteManifest(directory, change) {
  const path = join(directory, 'manifest.json'), manifest = JSON.parse(await readFile(path, 'utf8'));
  change(manifest); const { checksum: _, ...payload } = manifest;
  manifest.checksum = sha256(json(payload)); await writeFile(path, json(manifest));
}

test('export selects terminal native outputs and never traverses credential, memory, holding, task or raw-log stores', async () => {
  assert.equal(exported.outputs, 2); assert.deepEqual(exported.omitted, { active: 1, protected: 0, undelivered: 0 });
  assert.deepEqual(exported.exclusions, WORKSPACE_BACKUP_EXCLUSIONS);
  const verified = await verifyResearchWorkspaceBackup({ directory: bundle, expectedManifestSha256: exported.manifestSha256 });
  assert.equal(verified.verified, true);
  const files = await allFiles(bundle);
  assert.equal(files.length, exported.files + 1);
  assert.ok(files.every(name => name === 'manifest.json' || name.startsWith('files/outputs/run-')));
  const combined = Buffer.concat(await Promise.all(files.map(name => readFile(join(bundle, name))))).toString('utf8');
  assert.doesNotMatch(combined, /SENTINEL_DO_NOT_EXPORT|synthetic-not-a-secret|ETF_GUI_PROVIDER_KEY|chat\/completions/);
  assert.doesNotMatch(files.join('\n'), /session\.sqlite|run\.jsonl|\.env|project\.json|config-current|\/tasks\/|\/memory\/|\/holdings\//);
});

test('empty-directory atomic restore preserves report, citation, PDF, CSV, delivery and chart identities through native and CLI readers', async t => {
  const target = join(await scratch(t), 'restored'); await mkdir(target);
  const preview = await command('preview', '--bundle', bundle, '--project', target);
  assert.equal(preview.target, 'empty'); assert.equal(preview.outputs.length, 2);
  const receipt = await command('restore', '--bundle', bundle, '--project', target, '--expect-preview', preview.previewId, '--expect-manifest', exported.manifestSha256);
  assert.equal(receipt.restored, true); assert.equal(receipt.readOnly, true);
  const read = await readResearchOutput({ projectDir: target, runId: demo.reportRunId });
  assert.deepEqual(read.receipt, demo.report.receipt);
  assert.deepEqual(read.revision, demo.report.revision);
  assert.deepEqual(read.report, demo.report.report);
  assert.deepEqual(read.delivery.parts, demo.report.delivery.parts);
  assert.equal((await readResearchReport({ projectDir: target, runId: demo.reportRunId })).report.text, demo.report.report.text);
  assert.equal(read.imported.executionRestored, false);
  const original = await openArtifactStore({ directory: demo.report.directory, readOnly: true });
  const copied = await openArtifactStore({ directory: read.directory, readOnly: true });
  const formats = [];
  for (const artifactId of read.revision.attachmentIds) {
    const expected = await original.read(artifactId), actual = await copied.read(artifactId);
    assert.deepEqual(actual, expected); formats.push(actual.format);
  }
  assert.deepEqual(formats.sort(), ['csv', 'pdf']);
  const chartTask = await inspectResearchTask({ projectDir: demo.projectDir, runId: demo.chartRunId });
  const charts = await readOwnerChartViews(chartTask.run, { operatorText: chartTask.definition.question, chartSkill: chartTask.definition.chartSkill });
  const chartRead = await command('read', '--project', target, '--run', demo.chartRunId);
  assert.deepEqual(chartRead.charts, charts); assert.equal(charts.length, 1);
  assert.deepEqual(chartRead.charts[0].series[0].values, [12, 18]);
  assert.equal(chartRead.delivery.parts[0].content.charts.length, 1);
  await assert.rejects(workResearchTask({ projectDir: target, runId: demo.reportRunId }), error => error.code === 'ENOENT');
});

test('second export is stable and identical import is an inode-preserving no-op', async t => {
  const scratchRoot = await scratch(t), secondBundle = join(scratchRoot, 'second'), target = join(scratchRoot, 'restored');
  const second = await exportResearchWorkspace({ projectDir: demo.projectDir, directory: secondBundle });
  assert.equal(second.manifestSha256, exported.manifestSha256);
  await restore(target);
  const before = await allFiles(target), inode = (await stat(join(target, WORKSPACE_BACKUP_MARKER))).ino;
  const again = await restore(target, secondBundle);
  assert.equal(again.restored, false); assert.equal(again.unchanged, true);
  assert.deepEqual(await allFiles(target), before);
  assert.equal((await stat(join(target, WORKSPACE_BACKUP_MARKER))).ino, inode);
});

test('existing live workspace and a different imported backup are preserved on all-or-none conflict', async t => {
  const path = await scratch(t), target = join(path, 'target');
  await mkdir(target); await writeFile(join(target, 'project.json'), 'existing content stays byte-for-byte');
  const preview = await previewResearchWorkspaceImport({ directory: bundle, projectDir: target });
  assert.equal(preview.canRestore, false); assert.equal(preview.action, 'preserve-existing');
  await assert.rejects(restoreResearchWorkspaceBackup({ directory: bundle, projectDir: target, expectedPreview: preview.previewId }), code('WORKSPACE_BACKUP_CONFLICT'));
  assert.equal(await readFile(join(target, 'project.json'), 'utf8'), 'existing content stays byte-for-byte');
  assert.deepEqual(await readdir(target), ['project.json']);
  const restored = join(path, 'imported'); await restore(restored);
  const subset = join(path, 'subset');
  await exportResearchWorkspace({ projectDir: demo.projectDir, directory: subset, runIds: [demo.reportRunId] });
  const before = await readFile(join(restored, WORKSPACE_BACKUP_MARKER));
  const conflict = await previewResearchWorkspaceImport({ directory: subset, projectDir: restored });
  assert.equal(conflict.target, 'conflict');
  await assert.rejects(restoreResearchWorkspaceBackup({ directory: subset, projectDir: restored, expectedPreview: conflict.previewId }), code('WORKSPACE_BACKUP_CONFLICT'));
  assert.deepEqual(await readFile(join(restored, WORKSPACE_BACKUP_MARKER)), before);
});

test('target changes after preview reject before publication and preserve new content', async t => {
  const target = join(await scratch(t), 'target');
  const preview = await previewResearchWorkspaceImport({ directory: bundle, projectDir: target });
  await mkdir(target); await writeFile(join(target, 'new-report.md'), 'concurrent report');
  await assert.rejects(restoreResearchWorkspaceBackup({ directory: bundle, projectDir: target, expectedPreview: preview.previewId }), code('WORKSPACE_BACKUP_PREVIEW_STALE'));
  assert.deepEqual(await readdir(target), ['new-report.md']);
  assert.equal(await readFile(join(target, 'new-report.md'), 'utf8'), 'concurrent report');
});

test('cancellation after staging starts exposes no partial workspace and leaves no owned stage or lock', async t => {
  const path = await scratch(t), target = join(path, 'target');
  const preview = await previewResearchWorkspaceImport({ directory: bundle, projectDir: target });
  let observations = 0;
  const signal = { throwIfAborted() { if (++observations === 3) throw new DOMException('cancel staging', 'AbortError'); } };
  await assert.rejects(restoreResearchWorkspaceBackup({ directory: bundle, projectDir: target, expectedPreview: preview.previewId, signal }), { name: 'AbortError' });
  await assert.rejects(stat(target), error => error.code === 'ENOENT');
  assert.deepEqual(await readdir(path), []);
  assert.equal((await restore(target)).restored, true);
});

test('real SIGKILL during staged import and after publication permits cold-process retry without a stale mutex', { skip: process.platform !== 'linux' }, async t => {
  const path = await scratch(t);
  const program = `
    import { readdirSync } from 'node:fs';
    import { join, dirname } from 'node:path';
    import { pathToFileURL } from 'node:url';
    const [modulePath, directory, projectDir, expectedPreview, phase] = process.argv.slice(1);
    const { restoreResearchWorkspaceBackup } = await import(pathToFileURL(modulePath));
    function hasFile(path) { return readdirSync(path, { withFileTypes: true }).some(entry => entry.isFile() || entry.isDirectory() && hasFile(join(path, entry.name))); }
    function stopAt(point) { process.send({ point }); process.kill(process.pid, 'SIGSTOP'); }
    const signal = { throwIfAborted() {
      if (phase !== 'staged') return;
      const parent = dirname(projectDir);
      const stages = readdirSync(parent).filter(name => name.startsWith('.workspace-restore-stage-'));
      if (stages.some(name => hasFile(join(parent, name)))) stopAt('staged');
    } };
    const result = await restoreResearchWorkspaceBackup({ directory, projectDir, expectedPreview, signal });
    if (phase === 'committed') stopAt('committed');
    process.stdout.write(JSON.stringify(result));
  `;
  for (const phase of ['staged', 'committed']) {
    const parent = join(path, phase), target = join(parent, 'target'); await mkdir(parent);
    const preview = await previewResearchWorkspaceImport({ directory: bundle, projectDir: target });
    const child = spawn(process.execPath, ['--input-type=module', '-e', program, '--', resolve('src/workspace-backup.mjs'), bundle, target, preview.previewId, phase],
      { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
    let stderr = ''; child.stderr.on('data', bytes => { stderr += bytes; });
    const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
    const point = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Child did not reach crash checkpoint: ' + stderr)), 10000);
      child.once('message', value => { clearTimeout(timer); resolve(value.point); });
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('exit', code => { clearTimeout(timer); reject(new Error('Child exited before checkpoint: ' + code + ' ' + stderr)); });
    });
    assert.equal(point, phase);
    if (phase === 'staged') await assert.rejects(stat(target), error => error.code === 'ENOENT');
    else assert.equal((await readResearchOutput({ projectDir: target, runId: demo.reportRunId })).receipt.artifactId, demo.report.receipt.artifactId);
    child.kill('SIGKILL'); assert.deepEqual(await exited, { code: null, signal: 'SIGKILL' });
    assert.equal(stderr, ''); assert.ok(!(await readdir(parent)).some(name => name.endsWith('.lock')));
    // A new process does not reuse or need to clean a dead process's unique
    // staging directory. A published target is recognized as an exact no-op.
    const fresh = await command('preview', '--bundle', bundle, '--project', target);
    const retried = await command('restore', '--bundle', bundle, '--project', target, '--expect-preview', fresh.previewId);
    assert.equal(retried.restored, phase === 'staged'); assert.equal(retried.unchanged, phase === 'committed');
    assert.equal((await command('read', '--project', target, '--run', demo.reportRunId)).report.text, demo.report.report.text);
  }
});

test('changed member bytes and missing members fail integrity before any target write', async t => {
  const path = await scratch(t), changed = join(path, 'bundle'), target = join(path, 'target');
  await cp(bundle, changed, { recursive: true });
  const manifest = JSON.parse(await readFile(join(changed, 'manifest.json'), 'utf8'));
  const member = join(changed, 'files', manifest.files.find(file => file.path.endsWith('/report.md')).path);
  await writeFile(member, 'tampered');
  await assert.rejects(verifyResearchWorkspaceBackup({ directory: changed }), code('WORKSPACE_BACKUP_CHECKSUM'));
  await assert.rejects(previewResearchWorkspaceImport({ directory: changed, projectDir: target }), code('WORKSPACE_BACKUP_CHECKSUM'));
  await assert.rejects(stat(target), error => error.code === 'ENOENT');
  await rm(member);
  await assert.rejects(verifyResearchWorkspaceBackup({ directory: changed }), error => error.code === 'ENOENT');
});

test('path traversal, credential paths and oversized declarations are rejected even with recomputed manifest checksum', async t => {
  const path = await scratch(t);
  for (const [label, change] of [
    ['traversal', manifest => { manifest.files[0].path = '../outside.txt'; }],
    ['credential', manifest => { manifest.files[0].path = 'outputs/run-abcd/.env'; }],
    ['oversize', manifest => { manifest.files[0].bytes = 1024 ** 3; }],
    ['duplicate', manifest => { manifest.files.push(manifest.files[0]); }],
  ]) {
    const directory = join(path, label); await cp(bundle, directory, { recursive: true });
    await rewriteManifest(directory, change);
    await assert.rejects(verifyResearchWorkspaceBackup({ directory }), code('WORKSPACE_BACKUP_MANIFEST'), label);
  }
});

test('extra members, empty directories, symlinks and hardlinks are never silently imported', async t => {
  const path = await scratch(t), extra = join(path, 'extra'), directory = join(path, 'extra-dir');
  await cp(bundle, extra, { recursive: true }); await writeFile(join(extra, 'files', 'not-listed.txt'), 'unexpected');
  await assert.rejects(verifyResearchWorkspaceBackup({ directory: extra }), code('WORKSPACE_BACKUP_EXTRA_FILE'));
  await cp(bundle, directory, { recursive: true }); await mkdir(join(directory, 'files', 'unrelated'));
  await assert.rejects(verifyResearchWorkspaceBackup({ directory }), code('WORKSPACE_BACKUP_EXTRA_DIRECTORY'));
  for (const type of ['symlink', 'hardlink']) {
    const selected = join(path, type); await cp(bundle, selected, { recursive: true });
    const manifest = JSON.parse(await readFile(join(selected, 'manifest.json'), 'utf8'));
    const member = manifest.files[0].path, name = join(selected, 'files', member);
    await rm(name);
    if (type === 'symlink') await symlink(join(bundle, 'files', member), name);
    else await link(join(bundle, 'files', member), name);
    try { await assert.rejects(verifyResearchWorkspaceBackup({ directory: selected })); }
    finally { await rm(name); }
  }
});

test('restored bytes are rechecked and cannot shadow an existing or corrupt live task', async t => {
  const target = join(await scratch(t), 'restored'); await restore(target);
  const view = await readImportedResearchOutput({ projectDir: target, runId: demo.reportRunId });
  await mkdir(join(target, 'tasks')); await writeFile(join(target, 'tasks', demo.reportRunId + '.json'), '{broken');
  await assert.rejects(readResearchOutput({ projectDir: target, runId: demo.reportRunId }), SyntaxError);
  await rm(join(target, 'tasks'), { recursive: true });
  await writeFile(join(view.directory, 'report.md'), 'changed existing report');
  await assert.rejects(readResearchOutput({ projectDir: target, runId: demo.reportRunId }), code('WORKSPACE_BACKUP_CHECKSUM'));
  const preview = await previewResearchWorkspaceImport({ directory: bundle, projectDir: target });
  assert.equal(preview.target, 'conflict');
  await assert.rejects(restoreResearchWorkspaceBackup({ directory: bundle, projectDir: target, expectedPreview: preview.previewId }), code('WORKSPACE_BACKUP_CONFLICT'));
  assert.equal(await readFile(join(view.directory, 'report.md'), 'utf8'), 'changed existing report');
});

test('only reachable native artifact closure is accepted even if every transport checksum matches', async t => {
  const path = await scratch(t), selected = join(path, 'bundle'); await cp(bundle, selected, { recursive: true });
  const original = JSON.parse(await readFile(join(selected, 'manifest.json'), 'utf8'));
  const reportRoot = original.outputs.find(output => output.kind === 'report').directory;
  const roguePath = reportRoot + '/artifacts/objects/' + 'f'.repeat(64) + '.md';
  const bytes = Buffer.from('Unregistered material must not hitch a ride.');
  await writeFile(join(selected, 'files', roguePath), bytes);
  await rewriteManifest(selected, manifest => { manifest.files.push({ path: roguePath, sha256: sha256(bytes), bytes: bytes.length }); manifest.files.sort((a, b) => a.path < b.path ? -1 : 1); });
  await assert.rejects(verifyResearchWorkspaceBackup({ directory: selected }), code('WORKSPACE_BACKUP_UNREACHABLE_FILE'));
});

test('CLI rejects unknown and duplicated options and emits safe error codes without paths', async t => {
  const target = join(await scratch(t), 'never-created');
  for (const args of [
    ['restore', '--bundle', bundle, '--project', target],
    ['read', '--project', 'SECRET_PATH_SENTINEL', '--run', '../secret'],
    ['verify', '--bundle', bundle, '--force', 'true'],
    ['verify', '--bundle', bundle, '--bundle', bundle],
  ]) {
    await assert.rejects(execute(process.execPath, [cli, ...args]), error => {
      assert.equal(error.code, 1); assert.equal(error.stdout, '');
      assert.match(error.stderr, /WORKSPACE_BACKUP_/); assert.doesNotMatch(error.stderr, /SECRET_PATH_SENTINEL|workspace-backup-test-/); return true;
    });
  }
});

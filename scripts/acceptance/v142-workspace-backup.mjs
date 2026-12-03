import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkspaceBackupDemo } from '../../src/workspace-backup-demo.mjs';
import { readResearchOutput } from '../../src/research-project.mjs';
import { openArtifactStore } from '../../src/artifacts.mjs';

const execute = promisify(execFile), cli = new URL('../../src/workspace-backup-cli.mjs', import.meta.url).pathname;
const root = await mkdtemp(join(tmpdir(), 'v142-workspace-backup-'));
const command = async (...args) => {
  const result = await execute(process.execPath, [cli, ...args], { maxBuffer: 8 * 1024 * 1024 });
  assert.equal(result.stderr, ''); return JSON.parse(result.stdout);
};
try {
  const demo = await createWorkspaceBackupDemo({ projectDir: join(root, 'source') });
  const bundle = join(root, 'bundle'), projectDir = join(root, 'restored');
  const exported = await command('export', '--project', demo.projectDir, '--out', bundle);
  const verified = await command('verify', '--bundle', bundle, '--expect-manifest', exported.manifestSha256);
  const preview = await command('preview', '--bundle', bundle, '--project', projectDir, '--expect-manifest', exported.manifestSha256);
  assert.equal(preview.outputs.length, 2); assert.equal(preview.omitted.active, 1);
  const restored = await command('restore', '--bundle', bundle, '--project', projectDir, '--expect-preview', preview.previewId);
  assert.equal(restored.restored, true);
  // Destroy only the synthetic source after transfer; readback has no original
  // directory, task DB, provider key or network dependency to fall back to.
  await rm(demo.projectDir, { recursive: true });
  const report = await readResearchOutput({ projectDir, runId: demo.reportRunId });
  assert.deepEqual(report.report, demo.report.report); assert.deepEqual(report.revision, demo.report.revision);
  assert.deepEqual(report.delivery.parts, demo.report.delivery.parts);
  const store = await openArtifactStore({ directory: report.directory, readOnly: true });
  const attachmentFormats = [];
  for (const id of report.revision.attachmentIds) attachmentFormats.push((await store.read(id)).format);
  assert.deepEqual(attachmentFormats.sort(), ['csv', 'pdf']);
  const chart = await command('read', '--project', projectDir, '--run', demo.chartRunId);
  assert.equal(chart.charts.length, 1); assert.deepEqual(chart.charts[0].series[0].values, [12, 18]);
  const again = await command('preview', '--bundle', bundle, '--project', projectDir);
  const repeated = await command('restore', '--bundle', bundle, '--project', projectDir, '--expect-preview', again.previewId);
  assert.equal(repeated.unchanged, true);
  const markerBefore = await readFile(join(projectDir, '.workspace-backup.json'));
  await writeFile(join(report.directory, 'report.md'), 'existing changed report must survive conflict');
  const conflict = await command('preview', '--bundle', bundle, '--project', projectDir);
  assert.equal(conflict.canRestore, false);
  await assert.rejects(command('restore', '--bundle', bundle, '--project', projectDir, '--expect-preview', conflict.previewId));
  assert.equal(await readFile(join(report.directory, 'report.md'), 'utf8'), 'existing changed report must survive conflict');
  assert.deepEqual(await readFile(join(projectDir, '.workspace-backup.json')), markerBefore);
  assert.deepEqual((await readdir(projectDir)).sort(), ['.workspace-backup.json', 'outputs']);
  process.stdout.write(JSON.stringify({ candidate: '1.0.42', result: 'passed', network: 'none', externalProviderCalls: 0,
    fixtureSteps: demo.fixtureSteps, exportedOutputs: exported.outputs, exportedFiles: exported.files, omittedActiveTasks: exported.omitted.active,
    verified: verified.verified, restoredReportIdentity: report.receipt.artifactId, restoredRevisionIdentity: report.receipt.revisionId,
    sourceCitations: report.revision.sources.length, attachmentFormats, restoredCharts: chart.charts.length,
    originalProjectRemovedBeforeReadback: true, repeatedImport: 'unchanged', changedExistingReport: 'preserved', executionRestored: false }) + '\n');
} finally { await rm(root, { recursive: true, force: true }); }

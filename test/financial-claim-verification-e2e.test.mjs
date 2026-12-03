import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, readFile, readdir, rm} from 'node:fs/promises';
import {resolve, join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createResearchProject, submitResearchTask, workResearchTask, readResearchOutput} from '../src/research-project.mjs';
import {importProjectSources} from '../src/project-sources.mjs';
import {openFinancialClaimSources, verifyProjectFinancialClaims} from '../src/financial-claim-sources.mjs';
import {financialReportPdf, financialClaimsFor, fixtureSha256 as hash} from './fixtures/financial-claims.mjs';

const exec = promisify(execFile);
async function fingerprints(directory, prefix = '') {
  const values = [];
  for (const item of await readdir(join(directory, prefix), {withFileTypes: true})) {
    const name = prefix ? prefix + '/' + item.name : item.name;
    if (item.isDirectory()) values.push(...await fingerprints(directory, name));
    else values.push([name, hash(await readFile(join(directory, name)))]);
  }
  return values.sort(([a], [b]) => a.localeCompare(b));
}

test('one retained PDF: original importer -> delivered answer -> cold CLI checks -> restart/tamper boundaries', async t => {
  await mkdir('test-output', {recursive: true});
  const directory = await mkdtemp(resolve('test-output/financial-claims-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const projectDir = join(directory, 'project'), pdfPath = join(directory, 'mini-statement.pdf');
  const pdfBytes = financialReportPdf(), originalSha256 = hash(pdfBytes);
  await createResearchProject({directory: projectDir, config: {
    schemaVersion: 'research-project@1', gateway: {mode: 'fixture', provider: 'synthetic', protocol: 'fixture@1', model: 'no-provider'}, capabilities: ['pdf', 'report']
  }});
  await writeFile(pdfPath, pdfBytes);
  const imported = await importProjectSources({projectDir, files: [pdfPath]});
  assert.equal(imported.pdfSnapshot.schemaVersion, 'pdf-input-snapshot@2');
  assert.deepEqual(imported.pdfSnapshot.tables[0][0].headers, ['2025-Q2', '2026-Q1', '2026-Q2']);
  const manifestSha256 = imported.manifestSha256;
  const claims = financialClaimsFor(originalSha256), claimsFile = join(directory, 'claims.json');
  await writeFile(claimsFile, JSON.stringify({schemaVersion: 'financial-claims@1', claims}));

  // The original Agent's publication path stays in charge. Verification runs
  // after a synthetic answer was actually delivered through that existing path.
  const runId = 'financial-claim-fixture';
  await submitResearchTask({projectDir, runId, question: 'Summarize this synthetic quarterly report.', sourceManifestSha256: manifestSha256});
  const worked = await workResearchTask({projectDir, runId, gateway: {mode: 'fixture', async next({messages}) {
    const completed = messages.filter(m => m.role === 'tool');
    if (!completed.length) return {kind: 'calls', calls: [{id: 'read-report', name: 'read_pdf_page', arguments: {page: 1}}]};
    if (completed.length === 1) return {kind: 'calls', calls: [{id: 'save-answer', name: 'save_report', arguments: {
      text: 'Synthetic report: revenue was USD 120 million in Q2 2026 [1]. This saved answer remains available during independent claim verification.',
      sourceIds: [completed[0].result.value.sourceId]
    }}]};
    return {kind: 'final', text: 'Synthetic report saved.'};
  }}});
  assert.equal(worked.run.status, 'completed');
  const publicationBefore = await readResearchOutput({projectDir, runId});
  const before = await fingerprints(projectDir);

  // Editing/removing the original operator file cannot change retained evidence.
  await writeFile(pdfPath, Buffer.from('%PDF-source-replaced-after-import'));
  const command = ['src/financial-verify-cli.mjs', 'verify', '--project', projectDir, '--manifest', manifestSha256, '--claims', claimsFile];
  const first = await exec(process.execPath, command);
  const report = JSON.parse(first.stdout);
  assert.equal(first.stderr, '');
  assert.deepEqual(report.counts, {total: 8, verified: 5, mismatch: 2, unverified: 1});
  assert.deepEqual(report.pointCounts, {total: 3, verified: 3, mismatch: 0, unverified: 0});
  assert.equal(report.results[5].reasons[0], 'VALUE_MISMATCH');
  assert.equal(report.results[6].reasons[0], 'PERIOD_MISMATCH');
  assert.equal(report.results[7].reasons[0], 'SOURCE_MISSING');
  assert.equal(report.results[7].expected, null);
  assert.ok(report.results[0].sources.every(s => s.page === 1 && s.originalSha256 === originalSha256));
  assert.equal(report.sourceScope.manifestSha256, manifestSha256);
  assert.equal(report.sourceScope.snapshotSha256, imported.manifest.pdfBinding.snapshotSha256);
  const restarted = await exec(process.execPath, command);
  assert.deepEqual(JSON.parse(restarted.stdout), report);
  assert.deepEqual(await readResearchOutput({projectDir, runId}), publicationBefore);
  assert.deepEqual(await fingerprints(projectDir), before, 'verification and inventory must perform no writes');
  assert.deepEqual(await verifyProjectFinancialClaims({projectDir, manifestSha256, claims}), report);

  const inventoryCommand = ['src/financial-verify-cli.mjs', 'cells', '--project', projectDir, '--manifest', manifestSha256, '--page', '1', '--limit', '2'];
  const page1 = JSON.parse((await exec(process.execPath, inventoryCommand)).stdout);
  const page2 = JSON.parse((await exec(process.execPath, [...inventoryCommand, '--after', page1.next])).stdout);
  assert.equal(page1.total, 6); assert.equal(page1.items.length, 2); assert.equal(page2.items.length, 2);
  assert.equal(new Set([...page1.items, ...page2.items].map(x => x.ref)).size, 4);
  assert.ok(page1.items.every(x => x.page === 1 && x.pageSha256 === hash(imported.pdfSnapshot.pages[0])));
  const owner = await openFinancialClaimSources({projectDir, manifestSha256});
  assert.equal(owner.resolveCell(claims[7].source), null);
  assert.throws(() => owner.list({after: 'not-a-retained-cursor'}), {code: 'FINANCIAL_SOURCE_CURSOR_INVALID'});
  assert.deepEqual(await fingerprints(projectDir), before);

  // Changed retained bytes fail their existing content-addressed reader. They
  // cannot be repaired/re-imported behind the verification command's back.
  const snapshotFile = join(projectDir, 'sources', 'objects', imported.manifest.files[0].snapshotSha256 + '.json');
  const changed = JSON.parse(await readFile(snapshotFile, 'utf8')); changed.tables[0][0].rows[0].cells[2].text = '999';
  await writeFile(snapshotFile, JSON.stringify(changed));
  await assert.rejects(exec(process.execPath, command), error => {
    assert.equal(error.code, 1);
    assert.equal(JSON.parse(error.stderr).error, 'PROJECT_SOURCE_HASH_MISMATCH');
    assert.equal(error.stdout, ''); return true;
  });
});

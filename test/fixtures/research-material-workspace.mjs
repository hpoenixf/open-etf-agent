import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openResearchMaterials } from '../../src/research-project/materials.mts';
import { inspectResearchProject } from '../../src/research-project/project.mts';

export const liveConfig = {
  gateway: {
    provider: 'fixture-compatible-adapter',
    endpoint: 'https://adapter.example.invalid/v1/chat/completions',
    model: 'fixture-model',
    apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
  },
  limits: { model: 4 },
  pdfEvidence: 'source-bound@1'
};
export const env = { ETF_GUI_PROVIDER_KEY: 'fixture-placeholder' };
const fixture = JSON.parse(
  await readFile(new URL('../../fixtures/local-pdf.json', import.meta.url))
);
export const originalPdf = Buffer.from(fixture.documents.text.base64, 'base64');
export const originalCsv = Buffer.from('fund,caption\nTEST,"<tag>，中文"\n');
export const digest = (value) => createHash('sha256').update(value).digest('hex');
export const root = '/api/research-materials';
export const originalTaskList = (workspace) => readdir(join(workspace.projectDir, 'tasks'));

export async function register(workspace, host, { pdf, csv, stale }) {
  const { projectId } = await inspectResearchProject({ projectDir: workspace.projectDir });
  const store = await openResearchMaterials({
    projectDir: workspace.projectDir,
    projectId,
    create: true
  });
  const pdfFile = join(workspace.projectDir, 'fixture.pdf');
  const csvFile = join(workspace.projectDir, 'fixture.csv');
  const staleFile = join(workspace.projectDir, 'stale.txt');
  await Promise.all([
    writeFile(pdfFile, originalPdf),
    writeFile(csvFile, originalCsv),
    writeFile(staleFile, 'A previously selected file.')
  ]);
  await store.import({ id: pdf, file: pdfFile });
  await store.import({ id: csv, file: csvFile });
  await store.import({ id: stale, file: staleFile });
  const data = await host.get('/api/workspace').then((res) => res.json());
  assert.ok(data.capabilities.includes('research-material-preflight'));
  assert.equal(data.projectId, projectId);
  return { store, projectId, pdfFile, csvFile };
}

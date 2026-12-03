import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createResearchProject, submitResearchTask, workResearchTask, inspectResearchTask} from '../../src/research-project.mjs';
import {importProjectSources} from '../../src/project-sources.mjs';

export const SYNTHETIC_BODY_MARKER = 'SYNTHETIC_DIAGNOSTIC_PRIVATE_BODY_7731';
export const SYNTHETIC_RUN = 'synthetic-diagnostics-native';

/** An actual original Project/Session/Worker with a fixture gateway, never a hand-written database. */
export async function createDiagnosticProject(projectDir) {
  if (process.env.OPEN_ETF_AGENT_RUNTIME_STORE || process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL) throw new Error('SYNTHETIC_LOCAL_PROFILE_REQUIRED');
  await createResearchProject({directory: projectDir, config: {schemaVersion: 'research-project@1',
    gateway: {mode: 'fixture', provider: 'synthetic-diagnostics', protocol: 'fixture@1', model: 'synthetic-diagnostics'},
    capabilities: ['report'], researchDelivery: 'ordered-research-delivery@1',
    limits: {maxRounds: 8, maxTools: 8, model: 8, tool: 8, timeoutMs: 60000}}});
  const path = join(projectDir, 'synthetic-input.md');
  await writeFile(path, 'Synthetic source confirms Markdown and CSV export. ' + SYNTHETIC_BODY_MARKER + '\n');
  const source = await importProjectSources({projectDir, files: [path]});
  await submitResearchTask({projectDir, runId: SYNTHETIC_RUN,
    question: 'Read the synthetic source, send one committed section and save the report. ' + SYNTHETIC_BODY_MARKER,
    sourceManifestSha256: source.manifestSha256});
  let calls = 0;
  const call = (id, name, args) => ({kind: 'calls', calls: [{id, name, arguments: args}]});
  const gateway = {mode: 'fixture', async next({messages}) {
    calls++;
    const results = messages.filter(message => message.role === 'tool').map(message => message.result.value);
    const evidence = results.find(value => value?.sourceId);
    if (!evidence) return call('read', 'read_page', {documentId: source.catalog.documents[0].id, page: 1});
    if (!results.some(value => value?.schemaVersion === 'research-delivery-receipt@1')) return call('part', 'send_answer_part',
      {partId: 'first', text: 'Synthetic delivered section. ' + SYNTHETIC_BODY_MARKER, sourceRefs: [evidence.sourceId], chartCallIds: []});
    if (!results.some(value => value?.path === 'report.md')) return call('save', 'save_report',
      {text: '# Synthetic report\n\nCSV and Markdown. ' + SYNTHETIC_BODY_MARKER, sourceIds: [evidence.sourceId]});
    return {kind: 'final', text: 'Synthetic final answer. ' + SYNTHETIC_BODY_MARKER};
  }};
  const result = await workResearchTask({projectDir, runId: SYNTHETIC_RUN, gateway});
  if (result.run.status !== 'completed') throw new Error('SYNTHETIC_PROJECT_FAILED');
  const {run} = await inspectResearchTask({projectDir, runId: SYNTHETIC_RUN});
  return {runId: SYNTHETIC_RUN, directory: run.directory, rootUsage: run.rootUsage, modelCalls: calls};
}

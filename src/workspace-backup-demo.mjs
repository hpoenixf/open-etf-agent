import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createResearchProject, inspectResearchProject, inspectResearchTask, updateResearchProject, submitResearchTask, workResearchTask, readResearchOutput } from './research-project.mjs';
import { importProjectSources } from './project-sources.mjs';
import { RESEARCH_DELIVERY } from './research-delivery-parts.mjs';
import { INPUT_CHART_SKILL } from './financial-chart-input.mjs';
import { prepareGuiLiveConfig } from './gui-live-config.mjs';

// Fixed synthetic inputs use the original Project/Worker/Artifact contracts.
// The Chat Completions adapter below receives only in-process fixture responses.
export async function createWorkspaceBackupDemo({ projectDir, includeChart = true } = {}) {
  const scenario = JSON.parse(await readFile(new URL('../fixtures/workspace-backup/scenario.json', import.meta.url), 'utf8'));
  await createResearchProject({ directory: projectDir, config: {
    schemaVersion: 'research-project@1', gateway: { mode: 'fixture', provider: 'synthetic-workspace-backup', protocol: 'fixture@1', model: 'synthetic-only' },
    capabilities: ['report', 'pdf', 'csv'], researchDelivery: RESEARCH_DELIVERY,
    limits: { maxRounds: 12, maxTools: 12, model: 12, tool: 12, timeoutMs: 60000 },
  } });
  const textPath = join(projectDir, 'synthetic-input.md'), pdfPath = join(projectDir, 'synthetic-input.pdf');
  await writeFile(textPath, scenario.sourceText);
  const pdf = JSON.parse(await readFile(new URL('../fixtures/local-pdf.json', import.meta.url), 'utf8')).documents.text;
  await writeFile(pdfPath, Buffer.from(pdf.base64, 'base64'));
  const source = await importProjectSources({ projectDir, files: [textPath, pdfPath] });
  const reportRunId = scenario.reportRunId;
  await submitResearchTask({ projectDir, runId: reportRunId, question: 'TASK_PROMPT_SENTINEL_DO_NOT_EXPORT. Preserve synthetic source, PDF and CSV evidence.', sourceManifestSha256: source.manifestSha256 });
  let fixtureSteps = 0;
  const gateway = { mode: 'fixture', next({ messages }) {
    fixtureSteps++;
    const values = new Map(messages.filter(message => message.role === 'tool').map(message => [message.callId, message.result.value]));
    const call = (id, name, args) => ({ kind: 'calls', calls: [{ id, name, arguments: args }] });
    if (!values.has('text')) return call('text', 'read_page', { documentId: source.catalog.documents[0].id, page: 1 });
    if (!values.has('pdf')) return call('pdf', 'read_pdf_page', { page: 1 });
    if (!values.has('csv')) return call('csv', 'create_csv', { rows: [['period', 'synthetic-count'], ['Q2', '12'], ['Q3', '18']] });
    const sourceIds = ['text', 'pdf'].map(key => values.get(key).sourceId);
    if (!values.has('part')) return call('part', 'send_answer_part', { partId: 'synthetic-evidence', text: 'Synthetic evidence has been saved before the final report.\n', sourceRefs: sourceIds, chartCallIds: [] });
    if (!values.has('report')) return call('report', 'save_report', { text: scenario.reportText, sourceIds, attachmentIds: [values.get('csv').artifactId] });
    return { kind: 'final', text: 'Synthetic portable report complete. No external provider was contacted.' };
  } };
  const reportWork = await workResearchTask({ projectDir, runId: reportRunId, gateway });
  if (reportWork.run.status !== 'completed') throw Object.assign(new Error('WORKSPACE_BACKUP_DEMO_REPORT_FAILED'), { code: 'WORKSPACE_BACKUP_DEMO_REPORT_FAILED' });
  if (includeChart) {
    const current = await inspectResearchProject({ projectDir });
    const { config } = prepareGuiLiveConfig({ gateway: { provider: 'opencode-go-owner', endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions', model: 'synthetic-only', apiKeyEnv: 'ETF_GUI_PROVIDER_KEY' },
      limits: { model: 8, tool: 8, maxRounds: 8, maxTools: 8, timeoutMs: 60000 } }, { ETF_GUI_PROVIDER_KEY: 'synthetic-not-a-secret' });
    await updateResearchProject({ projectDir, config: { ...config, researchDelivery: RESEARCH_DELIVERY }, expectedConfigSha256: current.configSha256 });
    const fence = String.fromCharCode(96).repeat(3);
    await submitResearchTask({ projectDir, runId: scenario.chartRunId, question: 'TASK_CHART_PROMPT_SENTINEL_DO_NOT_EXPORT. Plot synthetic data.\n' + fence + 'financial-chart-data\n' + JSON.stringify(scenario.chartDataset) + '\n' + fence,
      sourceManifestSha256: null, chartSkill: INPUT_CHART_SKILL, authorization: { providerApproved: true, dataApproved: true, costApproved: true } });
    const fetchImpl = async (_url, options) => {
      fixtureSteps++;
      const request = JSON.parse(options.body);
      const values = new Map(request.messages.filter(message => message.role === 'tool').map(message => [message.tool_call_id, JSON.parse(message.content).value]));
      const call = (id, name, args) => Response.json({ choices: [{ message: { role: 'assistant', tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: 'tool_calls' }] });
      if (!values.has('data')) return call('data', 'read_supplied_chart_data', {});
      if (!values.has('chart')) return call('chart', 'build_financial_chart', values.get('data'));
      if (!values.has('part')) return call('part', 'send_answer_part', { partId: 'synthetic-chart', text: 'Synthetic counts increased from 12 to 18; not independently verified.\n', sourceRefs: [], chartCallIds: ['chart'] });
      return Response.json({ choices: [{ message: { role: 'assistant', content: 'Synthetic chart complete; the supplied data are not independently verified.' }, finish_reason: 'stop' }] });
    };
    const chartWork = await workResearchTask({ projectDir, runId: scenario.chartRunId, apiKey: 'synthetic-not-a-secret', fetchImpl });
    if (chartWork.run.status !== 'completed') throw Object.assign(new Error('WORKSPACE_BACKUP_DEMO_CHART_FAILED'), { code: 'WORKSPACE_BACKUP_DEMO_CHART_FAILED' });
    await submitResearchTask({ projectDir, runId: scenario.activeRunId, question: 'ACTIVE_PROMPT_SENTINEL_DO_NOT_EXPORT', sourceManifestSha256: null,
      authorization: { providerApproved: true, dataApproved: true, costApproved: true } });
  } else {
    await submitResearchTask({ projectDir, runId: scenario.activeRunId, question: 'ACTIVE_PROMPT_SENTINEL_DO_NOT_EXPORT', sourceManifestSha256: source.manifestSha256 });
  }
  for (const [path, sentinel] of [
    ['.env', 'CREDENTIAL_SENTINEL_DO_NOT_EXPORT'], ['holdings/owner.json', 'HOLDINGS_SENTINEL_DO_NOT_EXPORT'],
    ['memory/private.json', 'MEMORY_SENTINEL_DO_NOT_EXPORT'], ['outbound/rules.json', 'OUTBOUND_SENTINEL_DO_NOT_EXPORT'], ['raw-debug.log', 'RAW_LOG_SENTINEL_DO_NOT_EXPORT'],
  ]) {
    await mkdir(join(projectDir, ...path.split('/').slice(0, -1)), { recursive: true });
    await writeFile(join(projectDir, path), sentinel + '\n');
  }
  const { run } = await inspectResearchTask({ projectDir, runId: reportRunId });
  await writeFile(join(run.directory, 'unregistered-secret.txt'), 'UNREGISTERED_SENTINEL_DO_NOT_EXPORT');
  return { schemaVersion: 'workspace-backup-demo@1', projectDir, reportRunId, chartRunId: includeChart ? scenario.chartRunId : null, activeRunId: scenario.activeRunId,
    fixtureSteps, externalProviderCalls: 0, network: 'none', report: await readResearchOutput({ projectDir, runId: reportRunId }) };
}

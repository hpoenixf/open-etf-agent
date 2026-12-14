import { readFile, writeFile, appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  createResearchProject,
  inspectResearchProject,
  inspectResearchTask,
  submitResearchTask,
  workResearchTask,
  readProjectJson
} from './research-project/project.mts';
import { importProjectSources } from './research-project/sources.mts';
import { RESEARCH_DELIVERY } from './research-project/delivery-parts.mts';
import { resumeResearchDelivery } from './research-project/recovery.mts';

const fail = (code) => {
  throw Object.assign(new Error(code), { code });
};
const RUN = 'synthetic-long-research';
const PROFILE = 'research-recovery-demo@1';
const provider = 'synthetic-recovery-demo';

export async function createResearchRecoveryDemo({ projectDir }) {
  const project = await createResearchProject({
    directory: projectDir,
    config: {
      schemaVersion: 'research-project@1',
      gateway: { mode: 'fixture', provider, protocol: 'fixture@1', model: PROFILE },
      capabilities: ['report', 'knowledge', 'pdf'],
      researchDelivery: RESEARCH_DELIVERY,
      limits: { maxRounds: 14, maxTools: 14, model: 14, tool: 14, timeoutMs: 3600000 }
    }
  });
  const pdf = JSON.parse(
    await readFile(new URL('../fixtures/local-pdf.json', import.meta.url), 'utf8')
  ).documents.text;
  const selected = join(projectDir, 'synthetic-report.pdf'),
    index = join(projectDir, 'synthetic-index.md');
  await writeFile(selected, Buffer.from(pdf.base64, 'base64'), { flag: 'wx', mode: 0o600 });
  await writeFile(
    index,
    'Synthetic research index. The selected original PDF contains Edition A and Edition B export rows. Read physical pages 1 and 3; page 2 is blank.\n',
    { flag: 'wx', mode: 0o600 }
  );
  const bundle = await importProjectSources({ projectDir, files: [index, selected] });
  const receipt = {
    schemaVersion: PROFILE,
    runId: RUN,
    configSha256: project.configSha256,
    manifestSha256: bundle.manifestSha256
  };
  await writeFile(join(projectDir, 'research-recovery-demo.json'), JSON.stringify(receipt) + '\n', {
    flag: 'wx',
    mode: 0o600
  });
  await submitResearchTask({
    projectDir,
    runId: RUN,
    expectedConfigSha256: project.configSha256,
    question:
      'Search the selected synthetic source index, read original PDF physical pages 1 and 3, deliver findings and limitations in ordered sections, then save the report.',
    sourceManifestSha256: bundle.manifestSha256
  });
  return { ...receipt, projectDir, network: 'none', semanticQuality: 'synthetic-unreviewed' };
}

async function demoGateway(projectDir) {
  const receipt = await readProjectJson(join(projectDir, 'research-recovery-demo.json'), 4096);
  const project = await inspectResearchProject({ projectDir });
  if (
    receipt.schemaVersion !== PROFILE ||
    receipt.runId !== RUN ||
    receipt.configSha256 !== project.configSha256 ||
    project.config.gateway.mode !== 'fixture' ||
    project.config.gateway.provider !== provider ||
    project.config.researchDelivery !== RESEARCH_DELIVERY
  )
    fail('RECOVERY_DEMO_SCOPE');
  const { definition } = await inspectResearchTask({ projectDir, runId: RUN });
  if (definition.sourceManifestSha256 !== receipt.manifestSha256) fail('RECOVERY_DEMO_SCOPE');
  const tool = (id, name, args) => ({ kind: 'calls', calls: [{ id, name, arguments: args }] });
  return {
    mode: 'fixture',
    async next({ reservation }) {
      await appendFile(
        join(projectDir, 'synthetic-model-attempts.jsonl'),
        JSON.stringify({
          modelOrdinal: reservation.modelOrdinal,
          inputHash: reservation.inputHash
        }) + '\n'
      );
      const { run } = await inspectResearchTask({ projectDir, runId: RUN });
      const result = (id) =>
        run.snapshot.messages.find((message) => message.role === 'tool' && message.callId === id)
          ?.result.value;
      if (!result('index'))
        return tool('index', 'knowledge_query', { query: 'original PDF Edition' });
      if (!result('first-page')) return tool('first-page', 'read_pdf_page', { page: 1 });
      if (!result('third-page')) return tool('third-page', 'read_pdf_page', { page: 3 });
      const sourceRefs = [result('first-page').sourceId, result('third-page').sourceId];
      if (!result('findings'))
        return tool('findings', 'send_answer_part', {
          partId: 'findings',
          text: '## 已核对的原页\n\n合成 PDF 的物理页 1 与 3 已读入，原始字节与来源标识随本段保留。\n',
          sourceRefs,
          chartCallIds: []
        });
      if (!result('limitations'))
        return tool('limitations', 'send_answer_part', {
          partId: 'limitations',
          text: '## 范围与缺口\n\n本演练使用合成资料。空白物理页没有被当作新数据；未披露信息保持未知。\n',
          sourceRefs,
          chartCallIds: []
        });
      if (!result('report'))
        return tool('report', 'save_report', {
          text: '# Synthetic long research\n\nOriginal physical PDF pages 1 and 3 were read and retained.\n\nThe two previously delivered sections remain immutable. No external provider was contacted.',
          sourceIds: sourceRefs
        });
      return { kind: 'final', text: '合成研究已完成。两个已提交段落和原页引用可离线读回。' };
    }
  };
}

export async function workResearchRecoveryDemo({
  projectDir,
  resume = false,
  stopAfterPart,
  hostSignal
}) {
  if (
    stopAfterPart !== undefined &&
    (!Number.isSafeInteger(stopAfterPart) || stopAfterPart < 1 || stopAfterPart > 2)
  )
    fail('RECOVERY_DEMO_STOP');
  const gateway = await demoGateway(projectDir),
    stop = new AbortController();
  const interrupted = () => stop.abort();
  hostSignal?.addEventListener('abort', interrupted, { once: true });
  if (hostSignal?.aborted) stop.abort();
  const controls = {
    projectDir,
    runId: RUN,
    gateway,
    hostSignal: stop.signal,
    onDelivery({ receipt }) {
      if (receipt.ordinal === stopAfterPart) stop.abort();
    }
  };
  try {
    return resume ? await resumeResearchDelivery(controls) : await workResearchTask(controls);
  } finally {
    hostSignal?.removeEventListener('abort', interrupted);
  }
}

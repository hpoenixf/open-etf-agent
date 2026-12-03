import { fileURLToPath } from 'node:url';
import { createResearchProject, inspectResearchProject } from './research-project.mjs';
import { loadProjectSources } from './project-sources.mjs';
import { RESEARCH_DELIVERY } from './research-delivery-parts.mjs';
import { readAnnouncementInput, pollAnnouncementInput, listAnnouncementReviews, submitAnnouncementReview, resumeAnnouncementReview } from './announcement-revisions.mjs';

export const ANNOUNCEMENT_DEMO_INPUT = fileURLToPath(new URL('../fixtures/announcement-revisions/jingguan-2026-q3.json', import.meta.url));
export async function createAnnouncementDemo({ projectDir }) {
  await createResearchProject({ directory: projectDir, config: { schemaVersion: 'research-project@1', gateway: { mode: 'fixture', provider: 'synthetic', protocol: 'fixture@1', model: 'announcement-replay' }, capabilities: ['report'], researchDelivery: RESEARCH_DELIVERY, limits: { model: 12, tool: 12 } } });
  const input = await readAnnouncementInput(ANNOUNCEMENT_DEMO_INPUT);
  await pollAnnouncementInput({ projectDir, events: input.events.slice(0, 2) });
  const pending = await listAnnouncementReviews({ projectDir });
  await pollAnnouncementInput({ projectDir, events: input.events.slice(2) });
  const discovered = await listAnnouncementReviews({ projectDir });
  const revisionId = discovered.reports[0].reviews[0].revisionId;
  const submitted = await submitAnnouncementReview({ projectDir, revisionId });
  return { network: 'none', arrivalTimes: 'synthetic', model: 'fixture', pendingStatus: pending.reports[0].status, pendingReviews: pending.reports[0].reviews.length,
    revisionCount: discovered.reports[0].revisionCount, reviewCount: discovered.reports[0].reviews.length, ...submitted };
}

export async function workAnnouncementDemo({ projectDir, stopAfterPart = false, hostSignal }) {
  const project = await inspectResearchProject({ projectDir });
  if (project.config.gateway.mode !== 'fixture' || project.config.gateway.model !== 'announcement-replay') throw Object.assign(new Error('ANNOUNCEMENT_DEMO_ONLY'), { code: 'ANNOUNCEMENT_DEMO_ONLY' });
  const discovered = await listAnnouncementReviews({ projectDir }), { revisionId } = discovered.reports[0].reviews[0];
  const binding = await submitAnnouncementReview({ projectDir, revisionId });
  const sources = await loadProjectSources({ projectDir, manifestSha256: binding.sourceManifestSha256 });
  const stop = new AbortController(); let modelCalls = 0, notifications = 0;
  const partText = '已核对提取的最小事实：报告封面日期均为 2026-09-30，送出日期均为 2026-10-27。第 8 物理页 §5.4 地方政府债占基金资产净值比例由 0.47% 更正为 0.54%；公允价值仍为 43,045,386.71 元。这里只验证所列事实，不代表完整报告的投资结论。';
  const gateway = { mode: 'fixture', async next({ messages }) {
    modelCalls++;
    const results = messages.filter(m => m.role === 'tool').map(m => m.result);
    if (results.some(result => result.status !== 'succeeded')) throw new Error('Fixture tool did not succeed');
    const values = results.map(result => result.value), acquired = values.filter(value => value?.sourceId);
    for (const [index, doc] of sources.catalog.documents.entries()) if (!acquired.some(source => source.documentId === doc.id)) return { kind: 'calls', calls: [{ id: 'read-' + index, name: 'read_page', arguments: { documentId: doc.id, page: 1 } }], usage: null };
    if (!values.some(value => value?.schemaVersion === 'research-delivery-receipt@1')) return { kind: 'calls', calls: [{ id: 'deliver-revision', name: 'send_answer_part', arguments: { partId: 'revision-facts', text: partText, sourceRefs: acquired.map(source => source.sourceId), chartCallIds: [] } }], usage: null };
    if (!values.some(value => value?.path === 'report.md')) return { kind: 'calls', calls: [{ id: 'save-revision', name: 'save_report', arguments: { text: '# 公告更正复核\n\n' + partText, sourceIds: acquired.map(source => source.sourceId) } }], usage: null };
    return { kind: 'final', text: '公告更正复核已保存。' + acquired.map(source => '[[' + source.sourceId + ']]').join(' '), usage: null };
  } };
  const result = await resumeAnnouncementReview({ projectDir, revisionId, gateway, hostSignal: hostSignal ? AbortSignal.any([hostSignal, stop.signal]) : stop.signal,
    onDelivery() { notifications++; if (stopAfterPart) stop.abort(); } });
  return { network: 'none', model: 'fixture', modelCalls, notifications, ...result };
}

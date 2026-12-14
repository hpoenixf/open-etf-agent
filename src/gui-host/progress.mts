import { createHash } from 'node:crypto';
import { readConversationTurn } from '../conversation/service.mts';
import { readResearchPublication, readResearchReport } from '../research-project.mjs';
import { classifyResearchRecovery } from '../research-project/recovery.mts';
import { RESEARCH_CONTROL, evidenceMilestone } from '../research-control-policy.mjs';
import { dirname, resolve } from 'node:path';
import { readTimeline } from '../observe.mjs';
import { isReasoningEffort } from '../gateway.mjs';

// Only fields projected by the timeline reader may cross this boundary.
// Native progress metadata is optional: incomplete rows never prove a dispatch.
type TimelineEntry = {
  runId?: string;
  rootId?: string;
  sequence?: number;
  type?: string;
  kind?: string;
  name?: string;
  status?: string;
  reasoningEffort?: string;
};
type ProgressRun = {
  runId: string;
  rootId: string;
  directory?: string;
  status: string;
  definition?: {
    config?: { reasoningEffort?: string; researchControl?: string };
    limits: Parameters<typeof evidenceMilestone>[1];
  };
  snapshot?: {
    messages?: readonly {
      role: string;
      calls?: readonly { id: string; name: string }[];
      callId?: string;
      result?: { callId?: string; dispatched?: boolean; effective?: { name?: string } };
    }[];
  };
};
export type EffortReceipt = {
  requested: string;
  serialized: string | null;
  providerAdoption: 'unconfirmed';
};
type ProgressStep = {
  code:
    | 'started'
    | 'resumed'
    | 'tool_prepare'
    | 'tool_returned'
    | 'tool_unavailable'
    | 'synthesis'
    | 'interrupted'
    | 'acquisition_budget'
    | keyof typeof TERMINAL;
  label: string;
};
type ProgressResponse = {
  schemaVersion: 'gui-research-progress@1';
  steps: readonly ProgressStep[];
} & ({ status: 'available'; omitted: number } | { status: 'unavailable' | 'pending' });

export async function readGuiReasoningEffort(
  projectDir: string,
  run: ProgressRun | null | undefined,
  requested: unknown
): Promise<EffortReceipt | undefined> {
  if (typeof requested !== 'string' || !isReasoningEffort(requested)) return undefined;
  const result: EffortReceipt = { requested, serialized: null, providerAdoption: 'unconfirmed' };
  if (
    typeof run?.directory !== 'string' ||
    dirname(resolve(run.directory)) !== resolve(projectDir, 'outputs') ||
    run.definition?.config?.reasoningEffort !== requested
  )
    return result;
  try {
    const { entries }: { entries: readonly TimelineEntry[] } = await readTimeline(run.directory);
    if (
      entries.some(
        (e) =>
          e.type === 'model_proposal' &&
          e.runId === run.runId &&
          e.rootId === run.rootId &&
          Number.isSafeInteger(e.sequence) &&
          e.reasoningEffort === requested
      )
    )
      result.serialized = requested;
  } catch {
    /* No readable evidence is not proof of serialization. */
  }
  return result;
}

const TOOLS = Object.freeze({
  public_web_search: '公开网页搜索',
  public_web_search_deepseek: 'DeepSeek 网页搜索',
  public_web_search_yuanbao: '腾讯元宝网页搜索',
  public_web_read: '读取公开网页',
  public_web_continue: '继续读取已取得的网页',
  wind_fund_daily_close: '查询 Wind 基金日收盘价',
  read_page: '读取所选资料',
  read_pdf_page: '读取 PDF 文字',
  read_pdf_cell: '核对 PDF 表格',
  save_report: '保存报告',
  read_result: '读取已保存资料'
});
const TERMINAL = Object.freeze({
  completed: '回答已完成',
  failed: '本轮未完成',
  cancelled: '本轮已取消'
});
const UNAVAILABLE = Object.freeze({
  schemaVersion: 'gui-research-progress@1',
  status: 'unavailable',
  steps: []
});

function knownTool(name: unknown): name is keyof typeof TOOLS {
  return typeof name === 'string' && Object.hasOwn(TOOLS, name);
}
function terminal(status: string): status is keyof typeof TERMINAL {
  return Object.hasOwn(TERMINAL, status);
}
async function readMilestones(
  projectDir: string,
  run: ProgressRun | null | undefined
): Promise<ProgressResponse> {
  if (!run?.directory) return { ...UNAVAILABLE, status: 'pending' };
  // The caller selects the Run through the conversation journal, never by a
  // path or Run ID supplied by the browser. Reject a relocated or unsafe path.
  if (
    typeof run.directory !== 'string' ||
    dirname(resolve(run.directory)) !== resolve(projectDir, 'outputs')
  )
    return UNAVAILABLE;

  let entries: readonly TimelineEntry[];
  try {
    ({ entries } = await readTimeline(run.directory));
  } catch (error) {
    // During active writes the file may not exist yet or contain a partial
    // final record. The next poll retries the read, never the underlying Run.
    return error instanceof Error &&
      'code' in error &&
      error.code === 'ENOENT' &&
      run.status === 'active'
      ? { ...UNAVAILABLE, status: 'pending' }
      : UNAVAILABLE;
  }
  const steps: ProgressStep[] = [];
  const add = (code: ProgressStep['code'], label: string) => steps.push({ code, label });
  let found = false,
    started = false;
  for (const event of entries) {
    if (
      event.runId !== run.runId ||
      event.rootId !== run.rootId ||
      !Number.isSafeInteger(event.sequence)
    )
      continue;
    // The native log can repeat a sequence on recovery; source order remains
    // authoritative, so a sequence is never exposed or used as an identity.
    found = true;
    if (event.type === 'run_started' || event.type === 'run_resumed') {
      // The first durable Worker attaches to a pre-admitted Run, so its
      // initial open can be logged as resumed even without an interruption.
      add(started ? 'resumed' : 'started', started ? '继续原任务' : '开始处理问题');
      started = true;
    }
    if (event.type === 'tool_proposal' && knownTool(event.name))
      add('tool_prepare', '准备' + TOOLS[event.name]);
    if (event.type === 'tool_result' && knownTool(event.name)) {
      const tool = TOOLS[event.name];
      // “Returned” is intentionally neutral: the Runtime may carry a typed
      // provider refusal in a successfully returned tool result.
      if (['succeeded', 'reused'].includes(event.status ?? ''))
        add('tool_returned', tool + '已返回');
      if (['failed', 'rejected', 'cancelled', 'unknown'].includes(event.status ?? ''))
        add('tool_unavailable', tool + '未完成');
    }
    if (event.type === 'model_proposal' && event.kind === 'final')
      add('synthesis', '已生成正文，正在确认交付');
    if (event.type === 'worker_interrupted') add('interrupted', '处理曾中断');
  }
  if (run.status === 'active' && run.definition?.config?.researchControl === RESEARCH_CONTROL) {
    const messages = (run.snapshot?.messages ?? []).flatMap<
      Parameters<typeof evidenceMilestone>[0][number]
    >((frame) => {
      if (frame.role === 'assistant') return [{ role: 'assistant', calls: frame.calls }];
      if (frame.role === 'tool' && typeof frame.callId === 'string')
        return [{ role: 'tool', callId: frame.callId, result: frame.result }];
      return [];
    });
    const stage = evidenceMilestone(messages, run.definition.limits);
    if (stage) add('acquisition_budget', '已到取证预算的 ' + stage + '% 提醒点');
  }
  // run_finished is pre-settlement, not authoritative. Only the Session's
  // own terminal state is used here. Do not string-project any native fields.
  if (found && terminal(run.status)) add(run.status, TERMINAL[run.status]);
  return { schemaVersion: 'gui-research-progress@1', status: 'available', steps, omitted: 0 };
}

const windowSize = 80;
export async function readGuiResearchProgress(
  projectDir: string,
  run: ProgressRun | null | undefined
): Promise<ProgressResponse> {
  const view = await readMilestones(projectDir, run);
  if (view.status !== 'available') return view;
  const steps = view.steps.slice(-windowSize);
  return { ...view, steps, omitted: view.steps.length - steps.length };
}

type MessageRef = Parameters<typeof readConversationTurn>[0];
type Run = NonNullable<
  NonNullable<Awaited<ReturnType<typeof readConversationTurn>>>['task']
>['run'];

// Read the publication, not a log marker or an intermediate save_report. Return
// identities only: original text stays on the existing authorized result paths.
async function publicationIdentity(projectDir: string, run: Run) {
  const ref = { projectDir, runId: run.runId };
  try {
    const { publication } = await readResearchPublication(ref);
    if (!publication) return { status: 'not-published' as const };
    const { receipt, content } = publication;
    if (receipt.runId !== run.runId || receipt.rootId !== run.rootId)
      return { status: 'unavailable' as const };
    let reportSha256: string | null = null;
    if (run.snapshot.host?.receipt) {
      try {
        const { report } = await readResearchReport(ref);
        reportSha256 = report.sha256;
      } catch {
        // An absent artifact is not evidence against a verified answer.
      }
    }
    return {
      status: 'published' as const,
      revision: receipt.revision,
      sha256: createHash('sha256').update(content.text).digest('hex'),
      reportSha256
    };
  } catch {
    return { status: 'unavailable' as const };
  }
}

function executionState(run: Run) {
  if (terminal(run.status)) return run.status;
  if (run.status !== 'active') return 'unknown';
  if (run.snapshot.phase === 'awaiting-response') return 'awaiting-response';
  // An idle, never-claimed turn isn't an interruption. An interruption never
  // grants authority to resume: the normal command rechecks the current fence.
  if (run.fence === 0) return 'active';
  const recovery = classifyResearchRecovery(run);
  if (recovery.action === 'wait-owner') return 'active';
  return recovery.action === 'resume' ? 'recoverable' : 'interrupted';
}

const schemaVersion = 'run-progress@1' as const;
export async function readConversationProgress(ref: MessageRef, after?: string) {
  // Resolve the immutable conversation intent and checked Admission every time.
  // The cursor is neither a Run selector nor an authorization credential.
  const run = (await readConversationTurn(ref))?.task?.run;
  if (!run) return null;
  const timeline = await readMilestones(ref.projectDir, run);
  const omitted = Math.max(0, timeline.steps.length - windowSize);
  // Trace sequence can restart at 1. Hash only the ordered, safe projection,
  // including its omitted prefix, so a changed prefix is a gap, not a match.
  const hash = createHash('sha256').update(JSON.stringify([schemaVersion, run.runId, run.rootId]));
  const events = [];
  for (const [index, step] of timeline.steps.entries()) {
    hash.update(JSON.stringify([step.code, step.label]));
    if (index >= omitted)
      events.push({
        position: index + 1,
        cursor: hash.copy().digest('hex'),
        code: step.code,
        label: step.label
      });
  }
  const seen = after === undefined ? -1 : events.findIndex((event) => event.cursor === after);
  return {
    schemaVersion,
    mode: after === undefined ? 'snapshot' : seen < 0 ? 'reset' : 'delta',
    cursor: events.at(-1)?.cursor ?? null,
    snapshot: {
      status: timeline.status,
      execution: executionState(run),
      publication: await publicationIdentity(ref.projectDir, run),
      omitted
    },
    events: events.slice(seen + 1)
  };
}

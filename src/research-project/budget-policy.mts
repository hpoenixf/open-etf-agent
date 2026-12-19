import { LEGACY_CLOSE_TOOL } from '../data/tools.mts';
export {
  RESEARCH_CONTROL,
  DAILY_BRIEF_BUDGET,
  DAILY_TOOL_MAX
} from '../runtime/product-contract.mts';
// Project the existing run frames to the fields used by acquisition accounting.
type ToolCall = { id: string; name: string };
type ToolReceipt = { callId?: string; dispatched?: boolean; effective?: { name?: string } };
type ResearchFrame =
  | { role: 'assistant'; calls?: readonly ToolCall[] }
  | { role: 'tool'; callId: string; result?: ToolReceipt }
  | { role: 'system' | 'user' };
type EvidenceLimits = { maxRounds: number; maxTools: number };
type DailyBriefAllowance = { searches: number; remainingTools: number; slots: number };
type FilingAllowance = {
  filing: boolean;
  originalsRead: number;
  acquisitionCalls: number;
  slots: number;
  modelLimit: number;
};

const evidence = Object.freeze({ kind: 'evidence', debit: true });
const metered = Object.freeze({ kind: 'metered', debit: true });
const local = Object.freeze({ kind: 'bounded-local', debit: false });
const delivery = Object.freeze({ kind: 'delivery', debit: false });
type ToolPolicy = typeof evidence | typeof metered | typeof local | typeof delivery;
const toolPolicies = new Map<string, ToolPolicy>([
  ...[
    'search_pages',
    'read_page',
    'mcp_read_page',
    'read_pdf_page',
    'read_pdf_cell',
    'public_web_search',
    'public_web_search_deepseek',
    'public_web_search_yuanbao',
    'public_web_search_yuanbao_mcp',
    'public_web_read',
    'public_web_continue',
    'public_web_linked_pdf_page',
    'query_data',
    LEGACY_CLOSE_TOOL,
    'knowledge_query',
    'memory_search',
    'memory_read'
  ].map((name) => [name, evidence] as const),
  ...[
    'compute_chart_formula',
    'calculate_change',
    'update_research_needs',
    'select_research_intent',
    'request_deep_research',
    'read_research_skill'
  ].map((name) => [name, local] as const),
  ...['render_financial_chart', 'save_report', 'send_answer_part'].map(
    (name) => [name, delivery] as const
  ),
  ...[
    'read_result',
    'read_note',
    'read_skill',
    'read_skill_resource',
    'list_skills',
    'ask_response',
    'create_csv'
  ].map((name) => [name, metered] as const)
]);
export const researchToolPolicy = (name: string) => toolPolicies.get(name) ?? metered;
export function omitsToolDebit(active: boolean, proposed: string, effective = proposed) {
  return active === true && proposed === effective && !researchToolPolicy(proposed).debit;
}
export function evidenceUsage(messages: readonly ResearchFrame[]) {
  const calls = new Map<string, { name: string; group: ResearchFrame }>(),
    counted = new Set<string>(),
    groups = new Set<ResearchFrame>();
  for (const frame of messages) {
    if (frame.role === 'assistant' && Array.isArray(frame.calls))
      for (const call of frame.calls) {
        calls.set(call.id, { name: call.name, group: frame });
      }
    if (frame.role !== 'tool') continue;
    const entry = calls.get(frame.callId),
      result = frame.result;
    if (
      !entry ||
      counted.has(frame.callId) ||
      result?.callId !== frame.callId ||
      result.dispatched !== true ||
      researchToolPolicy(result.effective?.name ?? entry.name).kind !== 'evidence'
    )
      continue;
    counted.add(frame.callId);
    groups.add(entry.group);
  }
  return { calls: counted.size, rounds: groups.size };
}
export const MILESTONES = Object.freeze([20, 50, 80]);
const guidance: Readonly<Partial<Record<number, string>>> = {
  20: 'Check which evidence gaps matter to the question.',
  50: 'Start synthesizing verified evidence. Prioritize material gaps.',
  80: 'Stop broadening the search. Check only a gap that could change the conclusion, then write and deliver from existing evidence.'
};
export function evidenceMilestone(
  messages: readonly ResearchFrame[],
  { maxRounds, maxTools }: EvidenceLimits
) {
  if (
    !Number.isSafeInteger(maxRounds) ||
    maxRounds < 1 ||
    !Number.isSafeInteger(maxTools) ||
    maxTools < 1
  )
    return 0;
  const { calls, rounds } = evidenceUsage(messages);
  return (
    MILESTONES.filter(
      (level) => calls * 100 >= level * maxTools || rounds * 100 >= level * maxRounds
    ).at(-1) ?? 0
  );
}
export const evidenceAdvisory = (level: number) =>
  MILESTONES.includes(level)
    ? 'Evidence acquisition advisory: ' +
      level +
      '% of the acquisition allowance used. ' +
      guidance[level] +
      ' This is not task progress and does not grant more budget.'
    : null;

export const DAILY_SEARCH_RECOMMENDED = 15;
export const DAILY_SEARCH_MAX = 25;
const dailySearchTools = new Set([
  'public_web_search',
  'public_web_search_deepseek',
  'public_web_search_yuanbao',
  'public_web_search_yuanbao_mcp'
]);
export const isDailySearchTool = (name: string | undefined) =>
  name !== undefined && dailySearchTools.has(name);
export function dailySearchCount(messages: readonly ResearchFrame[]) {
  const proposals = new Map<string, string>(),
    completed = new Set<string>();
  for (const m of messages) {
    if (m.role === 'assistant') for (const c of m.calls ?? []) proposals.set(c.id, c.name);
    if (
      m.role === 'tool' &&
      m.result?.callId === m.callId &&
      m.result.dispatched === true &&
      proposals.has(m.callId) &&
      isDailySearchTool(m.result.effective?.name ?? proposals.get(m.callId))
    )
      completed.add(m.callId);
  }
  return completed.size;
}
export function dailyBriefTurn({ searches, remainingTools, slots }: DailyBriefAllowance) {
  if (slots <= 2 || remainingTools <= 0) return 'deliver';
  return searches >= DAILY_SEARCH_MAX
    ? 'close-search'
    : searches >= DAILY_SEARCH_RECOMMENDED
      ? 'recommend-close'
      : null;
}
export function complexFiling(text: unknown) {
  if (typeof text !== 'string') return false;
  const ownerRequest = text.slice(0, 2000);
  return (
    /财报|财务报告|年报|季报|financial (?:report|statements?)|earnings (?:report|release)|annual report|quarterly results|10-[qk]/iu.test(
      ownerRequest
    ) &&
    /解读|分析|多图|尽可能多|复算|比较|多季度|多期|analysis|deep dive|multiple charts|as many charts|recalculat|compare .*quarters/iu.test(
      ownerRequest
    )
  );
}

// Once a filing has readable original evidence, a long search phase must
// leave time for chart composition as well as the final answer. Short task
// budgets still reserve only their existing final turn.
export function closeFilingAcquisition({
  filing,
  originalsRead,
  acquisitionCalls,
  slots,
  modelLimit
}: FilingAllowance) {
  return (
    filing === true &&
    originalsRead > 0 &&
    (acquisitionCalls >= 10 || (modelLimit > 4 && slots <= 4))
  );
}

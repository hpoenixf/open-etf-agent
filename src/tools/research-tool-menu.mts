import { LEGACY_CLOSE_TOOL, DATA_TOOL_LABELS } from '../data/tools.mts';
import {
  hasResearchEvidence,
  readResearchIntent,
  RESEARCH_INTENT_TOOL
} from './research-intent.mts';
import type { ResearchHistory } from './research-intent.mts';

export const ON_DEMAND_TOOL_MENU = 'on-demand@1';

const families = Object.freeze({
  'local-text': ['search_pages', 'read_page', 'mcp_read_page', 'knowledge_query'],
  'local-pdf': ['read_pdf_page', 'read_pdf_cell'],
  'web-read': ['public_web_read'],
  'web-search': ['public_web_search'],
  'linked-pdf': ['public_web_linked_pdf_page'],
  'market-data': [LEGACY_CLOSE_TOOL],
  calculation: ['calculate_change'],
  chart: [
    'compute_chart_formula',
    'render_financial_chart',
    'read_supplied_chart_data',
    'build_financial_chart'
  ],
  csv: ['create_csv'],
  'memory-read': ['memory_search', 'memory_read', 'memory_list'],
  method: ['read_research_skill', 'list_skills', 'read_skill', 'read_skill_resource']
});

type ResearchToolFamily = keyof typeof families;
const familyOrder = Object.keys(families) as ResearchToolFamily[];
export type ResearchToolMenu = Readonly<{
  schemaVersion: typeof ON_DEMAND_TOOL_MENU;
  online: boolean;
  initial: readonly ResearchToolFamily[];
}>;
type MenuInput = Readonly<{
  question: string;
  localText?: boolean;
  localPdf?: boolean;
  research?: boolean;
  method?: boolean;
  chartInput?: boolean;
}>;
type ProjectionPhase = Readonly<{ controlled: boolean; rounds: number }>;
type EligibleTool = Readonly<{ name: string }>;

const controls = [
  ...Object.keys(DATA_TOOL_LABELS),
  'ask_response',
  'update_research_needs',
  'read_note',
  'save_report',
  'send_answer_part',
  'memory_save',
  'memory_revise',
  'memory_forget'
];
const searchAlternates = [
  'public_web_search_deepseek',
  'public_web_search_yuanbao',
  'public_web_search_yuanbao_mcp'
];

export function planResearchToolMenu({
  question,
  localText = false,
  localPdf = false,
  research = false,
  method = false,
  chartInput = false
}: MenuInput): ResearchToolMenu {
  const request = question.normalize('NFKC');
  const online =
    !/不(?:要|用|必|需要|允许)(?:再)?(?:联网|上网|搜索网页|访问外部)|禁止(?:联网|上网|访问外部)|\b(?:offline only|no (?:web|internet|external)(?: access| search| sources)?|(?:do not|don't) (?:browse|search online|use the internet))\b/iu.test(
      request
    );
  const url = /https:\/\/[^\s<>"`]+/iu.test(request);
  const pdf = /\bpdf\b/iu.test(request);
  const web =
    /网页|网站|官网|公告原文|网上|互联网|联网|\b(?:web(?:site|page)?|online|browse|issuer disclosure|source link)\b/iu.test(
      request
    );
  const current =
    /最新|今日|今天|本周|近期|实时|现在的|查证|核实|\b(?:latest|current|today(?:'s)?|this week|up.to.date|verify|fact.check)\b/iu.test(
      request
    );
  const market =
    /(?:查|看|获取|查询|核对).{0,12}(?:行情|净值|收盘价)|\b(?:latest|current|daily) (?:fund|etf) (?:price|close|nav)\b/iu.test(
      request
    );
  const requested: Record<ResearchToolFamily, boolean> = {
    'local-text': localText,
    'local-pdf': localPdf,
    'web-read': online && (url || web || current || research || (pdf && !localPdf)),
    // An explicit online PDF may still need discovery of its permitted HTML source.
    'web-search': online && ((pdf && !localPdf) || (!url && (web || current || research))),
    'linked-pdf': online && pdf && !localPdf,
    'market-data': online && market,
    calculation: /计算|复算|涨跌幅|\b(?:calculate|recalculate|compute|percentage change)\b/iu.test(
      request
    ),
    chart:
      chartInput ||
      /图表|绘图|作图|可视化|画.{0,4}图|\b(?:chart|visuali[sz]e|plot|graph)\b/iu.test(request),
    csv: /\bcsv\b|逗号分隔/iu.test(request),
    'memory-read': /记忆|我的偏好|\b(?:my preferences|memory|remember about me)\b/iu.test(request),
    method
  };
  return {
    schemaVersion: ON_DEMAND_TOOL_MENU,
    online,
    initial: familyOrder.filter((family) => requested[family])
  };
}

export function isResearchToolMenu(input: unknown): input is ResearchToolMenu {
  const value = input as Partial<ResearchToolMenu> | null | undefined;
  if (
    !value ||
    value.schemaVersion !== ON_DEMAND_TOOL_MENU ||
    typeof value.online !== 'boolean' ||
    Object.keys(value).sort().join(',') !== 'initial,online,schemaVersion' ||
    !Array.isArray(value.initial)
  )
    return false;
  const initial: readonly unknown[] = value.initial;
  const order = familyOrder.filter((family) => initial.includes(family));
  return initial.length === order.length && initial.every((family, i) => family === order[i]);
}

function addFamily(names: Set<string>, family: ResearchToolFamily): void {
  for (const name of families[family]) names.add(name);
}

function retainedResearchTools(
  menu: ResearchToolMenu,
  messages: ResearchHistory,
  names: Set<string>
): void {
  if (menu.online && readResearchIntent(messages) !== 'direct') {
    addFamily(names, 'web-read');
    addFamily(names, 'web-search');
  }
  let lastFreeSearchQualified = false;
  for (const [i, group] of messages.entries()) {
    if (group.role !== 'assistant' || !Array.isArray(group.calls)) continue;
    const calls: NonNullable<ResearchHistory[number]['calls']> = group.calls;
    for (const [offset, call] of calls.entries()) {
      const reply = messages[i + offset + 1];
      const result = reply?.result;
      if (
        reply?.role !== 'tool' ||
        reply.callId !== call.id ||
        result?.callId !== call.id ||
        result.dispatched !== true
      )
        continue;
      const value = result.value;
      if (call.name === 'public_web_search') {
        lastFreeSearchQualified =
          result.status === 'succeeded' &&
          value?.kind === 'public-web-search@1' &&
          value.provider === 'exa-public-preview';
      }
      if (result.status !== 'succeeded') continue;
      if (
        typeof value?.resultRef === 'string' &&
        /^(?:result|derived):sha256:[a-f0-9]{64}$/.test(value.resultRef)
      )
        names.add('read_result');
      if (
        !menu.online ||
        (call.name !== 'public_web_read' && call.name !== 'public_web_continue') ||
        value?.kind !== 'public-web-page@2'
      )
        continue;
      if (typeof value.nextCursor === 'string' && /^[a-f0-9]{64}$/.test(value.nextCursor))
        names.add('public_web_continue');
      const inventory = value.pdfLinks;
      if (
        inventory?.schemaVersion === 'web-pdf-link-inventory@1' &&
        inventory.originalSha256 === value.originalSha256 &&
        Array.isArray(inventory.links) &&
        inventory.links.some((link: unknown) =>
          /^web-pdf-link:sha256:[a-f0-9]{64}$/.test(
            (link as { id?: string } | null | undefined)?.id as string
          )
        )
      )
        addFamily(names, 'linked-pdf');
    }
  }
  if (menu.online && lastFreeSearchQualified) for (const name of searchAlternates) names.add(name);
}

// Eligibility comes from Host availability and the Runtime phase filters before
// this projection. A menu can retain an existing definition, never create one.
export function projectResearchToolMenu<Tool extends EligibleTool>(
  eligible: readonly Tool[],
  menu: ResearchToolMenu,
  messages: ResearchHistory,
  { controlled, rounds }: ProjectionPhase
): Tool[] {
  const names = new Set(controls);
  if (rounds === 0) names.add('propose_owner_memory');
  for (const family of menu.initial) {
    if (!menu.online && ['web-read', 'web-search', 'linked-pdf', 'market-data'].includes(family))
      continue;
    addFamily(names, family);
  }
  retainedResearchTools(menu, messages, names);
  const projected = eligible.filter((tool) => names.has(tool.name));
  if ((rounds === 0 && hasResearchEvidence(projected)) || (controlled && rounds > 0)) {
    names.add(RESEARCH_INTENT_TOOL);
    return eligible.filter((tool) => names.has(tool.name));
  }
  return projected;
}

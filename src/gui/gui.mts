import { privateHoldingIntent } from './portfolio-intent.mts';
import type { AnswerReference } from '../conversation/answer-reference.mts';
import type { EffortReceipt } from '../gui-host/progress.mts';
import type { readConversationProgress } from '../conversation/progress.mts';
import {
  mountScheduleManagementPage,
  readScheduleManagement
} from './schedule-management-page.mts';
import { clarificationPanel } from './clarification.mts';
import { answerFeedback } from './answer-feedback.mts';
import { requestUsage } from './request-usage.mts';
import { downloadAnswerImage } from './answer-image.mts';
import { createFinancialChartView } from './financial-chart-view.mts';
import { publicPdfNavigationQuery } from './public-pdf-navigation.mts';
import { dailyBriefMarkdown, renderMarkdown } from './markdown.mts';
import { mountOwnerMemory, requestOwnerMemory } from './owner-memory.mts';
import { mountHomeRecommendations, homeActionId } from './home-recommendations.mts';
import type { Card, RecommendationRef } from '../home-recommendations/engine.mts';
type Draft = {
  question: string;
  sourceId?: string;
  materialSelectionId?: string;
  researchDepth?: string;
  reasoningEffort?: string;
  skillId?: string;
  chartSkill?: string;
};
type PendingTurn = {
  homeRef?: RecommendationRef;
  conversationId: string;
  input: Draft & { messageId: string; attachmentId?: string; answerReference?: AnswerReference };
};
type Workspace = {
  projectId: string;
  usageScope?: string;
  mode: string;
  conversations: { id: string; title?: string }[];
  sources: { id: string; title: string }[];
  turnPagination?: boolean;
  capabilities: string[];
  reasoningEffort?: { status: string; options: string[] };
  toolCatalog?: {
    skills: { id: string; label: string }[];
    tools: { label: string; note: string }[];
  };
  liveNotice?: {
    freeform?: boolean;
    maxModelCallsPerRun?: number;
    publicSofrDate?: string;
    connectivity?: {
      linkedPdf?: boolean;
      search?: boolean;
      searchProvider?: string;
      searchAlternates?: string[];
      web?: boolean;
      wind?: boolean;
    };
  };
};
type Conversation = { id: string; messages: Turn[]; title?: string; older?: string | null };
type MemoryReceipt = { status: string; body?: string; callId?: string };
type Chart = { series?: { receiptId?: string }[] };
type ChartBatch = { container: HTMLElement; finished: () => boolean; next: () => void };
type Turn = {
  id: string;
  status: string;
  code?: string | null;
  phase: string | null;
  working: boolean;
  answerReference?: AnswerReference;
  referencedAnswer?: AnswerReference;
  clarification?: Parameters<typeof clarificationPanel>[0];
  recoveryAction?: 'resume' | 'settle-expiry' | 'reconcile-receipt';
  question?: string;
  brief?: { window?: Parameters<typeof dailyBriefMarkdown>[1] };
  runId?: string;
  sourceId?: string | null;
  attachment?: { name: string; pages: number };
  frozenMaterials?: boolean;
  deepProgress?: Progress['deepProgress'];
  effectiveResearchIntent?: 'deep' | 'research' | 'direct' | 'standard';
  researchDepth?: 'auto' | 'standard' | 'deep';
  reasoningEffort?: EffortReceipt;
  evidenceAssessment?: string;
  error?: unknown;
  output?: {
    warning?: string;
    publicationStatus?: string;
    feedbackTarget?: { revision: number; bodySha256: string };
    answer?: string;
    report?: { text: string };
    sources?: Evidence[];
  };
  memoryCapture?: MemoryReceipt;
  chartViews?: Chart[];
};
type Evidence = { pdfPage?: number; text: string; sha256?: string };
type ProgressPage = NonNullable<Awaited<ReturnType<typeof readConversationProgress>>>;
type ProgressEntry = {
  cursor?: string | null;
  open: boolean;
  details?: HTMLDetailsElement;
  technicalOpen?: boolean;
  technicalDetails?: HTMLDetailsElement | null;
  content?: HTMLElement;
  loading?: boolean;
  cachedTerminal?: boolean;
  data?: Progress;
};
type Progress = {
  execution?: string;
  status?: string;
  researchIntent?: string;
  steps?: { label: string }[];
  omitted?: number;
  deepProgress?: { phase: string; originalsRead: number; unavailableSourceChecks?: number };
};
type InlineCitation = [HTMLSpanElement, string, number];
type SourcesEntry = {
  project: string;
  conversation: string;
  selection: number;
  messageId: string;
  open: boolean;
  content?: HTMLElement;
  value?: ReadSourceReply;
  loading?: boolean;
  inline?: InlineCitation[];
};
type ReadSourceReply = {
  messageId?: string;
  conversationId?: string;
  projectId?: string;
  availability: string;
  publicData?: { source: string; requestedOn: string; value: string | null; status: string };
  readSources?: {
    kind: string;
    id: string;
    cited: boolean;
    citationRef?: string;
    text: string;
    url: string;
    page: number;
    pages: number;
    cell?: { caption?: string; rowLabel: string; header: string; unit: string };
  }[];
};
type PageState = {
  workspace: Workspace | null;
  conversation: string | null;
  detail: Conversation | null;
  poll?: ReturnType<typeof setTimeout>;
  submitting: boolean;
  sending: boolean;
  sendAcknowledged: boolean;
  loading: 'sent' | 'open' | null;
  loadFailed: boolean;
  pending: PendingTurn | null;
  failures: number;
  selection: number;
  refreshSequence: number;
  appliedRefresh: number;
  progress: Map<string, ProgressEntry>;
  readSources: Map<string, SourcesEntry>;
  stopping: Map<
    string,
    { conversationId: string; messageId: string; key: string; selection: number }
  >;
};
type TurnHistory = {
  anchor?: string;
  before?: string | null;
  opened: boolean;
  loading: boolean;
  retry: boolean;
};
type ScheduleResult = Awaited<ReturnType<typeof readScheduleManagement>>;
type ScheduleEditor = {
  homeRef?: RecommendationRef;
  kind: 'daily-watch' | 'daily-digest';
  id?: string | null;
};
type ScheduleLink = { date: string; conversationId?: string; messageId?: string };
type ScheduleHistory = ScheduleLink & {
  status: string;
  emailStatus: string;
  baseline?: ScheduleLink;
};
type DailyWatch = {
  emailConsentToken?: string;
  autorun?: boolean;
  emailAvailable: boolean;
  emailContentMode?: string;
  emailPreview?: string;
  digest?: {
    consentToken?: string;
    available: boolean;
    localTime?: string;
    enabled: boolean;
    requiresConfirmation?: boolean;
    recipientPreview?: string;
    history?: { date: string; status: string }[];
  };
  items: {
    id: string;
    question: string;
    localTime: string;
    enabled: boolean;
    emailConfirmed: boolean;
    digestConfirmed: boolean;
    history?: ScheduleHistory[];
  }[];
};
type Controls = Record<
  | 'history-toggle'
  | 'evidence-toggle'
  | 'new'
  | 'owner-memory-link'
  | 'schedule-management-link'
  | 'daily-save'
  | 'daily-digest-save'
  | 'schedule-digest-link'
  | 'schedule-cancel'
  | 'conversation-retry'
  | 'turn-history-load'
  | 'turn-history-latest'
  | 'chart-skill-clear'
  | 'material-refresh'
  | 'material-preview'
  | 'material-freeze'
  | 'material-clear'
  | 'send'
  | 'stop'
  | 'close-evidence',
  HTMLButtonElement
> &
  Record<
    | 'history-search'
    | 'daily-question'
    | 'daily-time'
    | 'daily-enabled'
    | 'daily-digest-watch'
    | 'daily-email'
    | 'daily-digest-time'
    | 'daily-digest-on'
    | 'pdf-file',
    HTMLInputElement
  > &
  Record<'daily-form' | 'daily-digest-form' | 'composer', HTMLFormElement> &
  Record<
    | 'source'
    | 'chart-skill'
    | 'research-depth'
    | 'reasoning-effort'
    | 'material-pdf'
    | 'material-text',
    HTMLSelectElement
  > &
  Record<'question', HTMLTextAreaElement> &
  Record<
    | 'chart-skill-picker'
    | 'pdf-picker'
    | 'research-settings'
    | 'mode-disclosure'
    | 'material-preflight',
    HTMLDetailsElement
  > &
  Record<'mobile-evidence', HTMLDialogElement> &
  Record<'evidence-template', HTMLTemplateElement>;
function byId<K extends keyof Controls>(id: K): Controls[K];
function byId(id: string): HTMLElement;
function byId(id: string) {
  return document.getElementById(id)!;
}

const state: PageState = {
  workspace: null,
  conversation: null,
  detail: null,
  submitting: false,
  sending: false,
  sendAcknowledged: false,
  loading: null,
  loadFailed: false,
  pending: null,
  failures: 0,
  selection: 0,
  refreshSequence: 0,
  appliedRefresh: 0,
  progress: new Map(),
  readSources: new Map(),
  stopping: new Map()
};
const freshTurnHistory = (anchor?: string): TurnHistory => ({
  anchor,
  before: undefined,
  opened: false,
  loading: false,
  retry: false
});
let turnHistory = freshTurnHistory(undefined);
const statusLabels: Record<string, string> = {
  'admission-pending': '接收待确认',
  completed: '已完成',
  failed: '未完成',
  cancelled: '已取消',
  active: '等待执行',
  fenced: '已暂停',
  unknown: '结果未知'
};
const phaseLabels: Record<string, string> = {
  ready: '已接收',
  'proposal-sealed': '正在处理',
  'result-consumed': '正在整理证据',
  'awaiting-response': '等待回复',
  'awaiting-approval': '等待确认'
};
function make<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, cls?: string) {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}
// A URL opened from the timeline retains the server-issued precondition
// for every workbench read/action, including after another tab signs in.
const timelineOriginalScope = /^\?timelineOriginal=([a-f0-9]{64})$/u.exec(location.search)?.[1];
let timelineOriginalRejected = false;
async function workspaceFetch(path: string, options?: RequestInit): Promise<Response> {
  if (!timelineOriginalScope) return fetch(path, options);
  if (timelineOriginalRejected) throw Error('OWNER_TIMELINE_WORKSPACE_CHANGED');
  const headers = new Headers(options?.headers);
  headers.set('x-owner-timeline-workspace', timelineOriginalScope);
  const result = await fetch(path, { ...options, headers, redirect: 'error' });
  if (result.status === 412 || result.status === 401) {
    timelineOriginalRejected = true;
    location.replace('/timeline#workspace-changed');
    throw Error('OWNER_TIMELINE_WORKSPACE_CHANGED');
  }
  return result;
}
async function api<T = unknown>(
  path: string,
  body?: unknown,
  timeoutMs?: number,
  scope?: string
): Promise<T> {
  const post = body !== undefined;
  const options: RequestInit = post
    ? {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(scope ? { 'x-owner-timeline-workspace': scope } : {})
        },
        body: JSON.stringify(body)
      }
    : {};
  if (timeoutMs) options.signal = AbortSignal.timeout(timeoutMs);
  const result = await workspaceFetch(path, options);
  const data = await result.json();
  if (!result.ok) throw Error(data.error ?? 'HTTP_' + result.status);
  return data;
}
function message(text?: string) {
  const n = byId('notice');
  n.hidden = !text;
  n.textContent = text ?? '';
}
function activeWorkspace(): Workspace {
  if (!state.workspace) throw Error('WORKSPACE_UNAVAILABLE');
  return state.workspace;
}
function pendingKey() {
  return (
    (ownerMode() ? 'local-gui-pending@3:' : 'local-gui-pending@2:') + activeWorkspace().projectId
  );
}
function draftKey(id = state.conversation) {
  return 'local-gui-draft@1:' + activeWorkspace().projectId + ':' + (id ?? 'new');
}
const effortLabels = new Map([
  ['low', '低'],
  ['high', '高'],
  ['max', '最高']
]);
function availableEffort() {
  const policy = state.workspace?.reasoningEffort;
  if (!ownerMode() || policy?.status !== 'available' || !Array.isArray(policy.options)) return [];
  return [...effortLabels.keys()].filter((option) => policy.options.includes(option));
}
function requestedEffort(value?: string) {
  return availableEffort().includes(value ?? '') ? value : undefined;
}
function effortField(value?: string) {
  const reasoningEffort = requestedEffort(value);
  return reasoningEffort ? { reasoningEffort } : {};
}
function configureEffortPicker() {
  const field = byId('reasoning-effort'),
    selected = field.value,
    options = availableEffort();
  byId('reasoning-effort-picker').hidden = options.length === 0;
  field.replaceChildren(
    ...['', ...options].map((value) => {
      const option = make('option', effortLabels.get(value) ?? '默认（不指定）');
      option.value = value;
      return option;
    })
  );
  field.value = options.includes(selected) ? selected : '';
}
function effortHistory(value: Turn['reasoningEffort']) {
  const requested = effortLabels.get(value?.requested ?? ''),
    serialized = effortLabels.get(value?.serialized ?? '');
  if (!requested) return null;
  if (!serialized) return '模型思考强度：请求 ' + requested + '；未记录发送值。';
  return (
    '模型思考强度：请求 ' +
    requested +
    ' · 已写入请求 ' +
    serialized +
    '；提供方实际采用情况未确认。'
  );
}
function selectedTurnSkill(): Pick<Draft, 'chartSkill' | 'skillId'> {
  const field = byId('chart-skill'),
    value = field.value;
  if (byId('chart-skill-picker').hidden) return {};
  if (value === 'financial-chart@1')
    return { chartSkill: value, ...(activeWorkspace().toolCatalog ? { skillId: 'auto' } : {}) };
  return activeWorkspace().toolCatalog ? { skillId: value || 'auto' } : {};
}
function configureToolCatalog() {
  const catalog = activeWorkspace().toolCatalog;
  const field = byId('chart-skill');
  const supportsChart = activeWorkspace().capabilities.includes('financial-chart-skill');
  const rows = catalog?.skills ?? [
    { id: 'auto', label: '自动' },
    ...(supportsChart ? [{ id: 'financial-chart@1', label: '金融图表' }] : [])
  ];
  field.replaceChildren(
    ...rows.map(({ id, label }) => {
      const option = document.createElement('option');
      option.value = id === 'auto' ? '' : id;
      option.textContent = label;
      return option;
    })
  );
  const tools = catalog?.tools ?? [];
  byId('owner-tool-inventory').hidden = tools.length === 0;
  byId('owner-tool-list').replaceChildren(
    ...tools.map(({ label, note }) => {
      const row = document.createElement('li'),
        name = document.createElement('strong'),
        hint = document.createElement('small');
      name.textContent = label;
      hint.textContent = note;
      row.append(name, hint);
      return row;
    })
  );
  byId('chart-skill-picker').hidden = !catalog && !supportsChart;
  byId('chart-skill-slot').hidden = byId('chart-skill-picker').hidden;
}
type MaterialChoice = { id: string; version: number };
type MaterialRow = MaterialChoice & {
  status: string;
  name?: string;
  kind?: string;
  pages?: { page: number; readable: boolean }[];
  preview?: { page: number; text: string };
};
type MaterialPreview = { items: MaterialRow[]; previewId: string; canFreeze: boolean };
type MaterialReceipt = { id: string; items: MaterialRow[]; canSubmit: boolean };
let chosenMaterials: string | undefined;
let materialsReady = false;
let materialsEditing = false;
let materialsEpoch = 0;
let materialPreview: MaterialPreview | undefined;
const materialsAvailable = () =>
  state.workspace?.capabilities.includes('research-material-preflight') === true;
const materialFields = () => [byId('material-pdf'), byId('material-text')];
function materialStatus(text: string) {
  byId('material-status').textContent = text;
}
function renderMaterialRows(rows: MaterialRow[]) {
  const label: Record<string, string> = {
    readable: '可读',
    missing: '缺失',
    removed: '已移除',
    unreadable: '不可读'
  };
  byId('material-evidence').replaceChildren(
    ...rows.map((row) => {
      const item = make('li');
      item.append(make('strong', (row.name ?? row.id) + ' · ' + (label[row.status] ?? '未核实')));
      if (row.pages)
        item.append(
          make(
            'p',
            row.kind === 'pdf'
              ? '共 ' + row.pages.length + ' 个物理页；空白页保留原页码。'
              : '共 ' + row.pages.length + ' 个文本片段。'
          )
        );
      if (row.preview) item.append(make('pre', row.preview.text));
      return item;
    })
  );
}
function materialSelectors(): MaterialChoice[] {
  return materialFields()
    .map((field) => field.value)
    .filter((value) => !!value)
    .map((value) => {
      const [id, version] = value.split(':');
      return { id, version: Number(version) };
    });
}
async function materialChoices() {
  if (!materialsAvailable()) return;
  try {
    const { items } = await api<{ items: MaterialChoice[] }>('/api/research-materials');
    for (const field of materialFields()) {
      const selected = field.value;
      field.replaceChildren(
        make('option', '选择资料'),
        ...items.map((item) => {
          const option = make('option', item.id + ' · v' + item.version);
          option.value = item.id + ':' + item.version;
          return option;
        })
      );
      field.options[0].value = '';
      field.value = [...field.options].some((option) => option.value === selected) ? selected : '';
    }
    if (!items.length && !chosenMaterials)
      materialStatus('项目还没有登记资料。请先通过 research material register 登记，再刷新。');
  } catch {
    materialStatus('暂时无法列出已登记资料。');
  }
}
function editMaterialSelection(clear = false) {
  materialsEpoch++;
  chosenMaterials = undefined;
  materialsReady = false;
  materialPreview = undefined;
  if (clear) for (const field of materialFields()) field.value = '';
  materialsEditing = !clear && materialSelectors().length > 0;
  byId('material-freeze').disabled = true;
  renderMaterialRows([]);
  materialStatus(materialsEditing ? '先预览，再冻结；冻结后仍需另行确认并提交。' : '');
  saveDraft();
  controls();
}
async function restoreMaterials(id?: string) {
  const epoch = ++materialsEpoch;
  chosenMaterials = materialsAvailable() && id && /^[a-f0-9]{64}$/.test(id) ? id : undefined;
  materialsReady = false;
  materialsEditing = false;
  materialPreview = undefined;
  for (const field of materialFields()) field.value = '';
  byId('material-freeze').disabled = true;
  renderMaterialRows([]);
  materialStatus('');
  if (!chosenMaterials) return;
  byId('material-preflight').open = true;
  materialStatus('正在读回冻结资料…');
  controls();
  try {
    const receipt = await api<MaterialReceipt>(
      '/api/research-materials/selections/' + chosenMaterials
    );
    if (materialsEpoch !== epoch) return;
    materialsReady = receipt.canSubmit;
    renderMaterialRows(receipt.items);
    materialStatus(
      receipt.canSubmit ? '已冻结；尚未提交研究。' : '冻结资料已不可用于新研究，请重新选择。'
    );
  } catch {
    if (materialsEpoch !== epoch) return;
    materialStatus('无法核实冻结资料，请重新选择。');
  }
  controls();
}
byId('material-preflight').addEventListener('toggle', () => {
  if (byId('material-preflight').open) void materialChoices();
});
byId('material-refresh').addEventListener('click', () => void materialChoices());
byId('material-clear').addEventListener('click', () => editMaterialSelection(true));
for (const field of materialFields())
  field.addEventListener('change', () => editMaterialSelection());
byId('material-preview').addEventListener('click', async () => {
  if (!materialsAvailable() || state.pending || state.submitting) return;
  const items = materialSelectors();
  editMaterialSelection();
  const epoch = materialsEpoch;
  if (!items.length || new Set(items.map((item) => item.id)).size !== items.length) {
    materialStatus('请选择不同的 PDF 和文本资料。');
    return;
  }
  try {
    const reply = await api<MaterialPreview>('/api/research-materials/preview', {
      projectId: activeWorkspace().projectId,
      items
    });
    if (epoch !== materialsEpoch) return;
    materialPreview = reply;
    renderMaterialRows(reply.items);
    byId('material-freeze').disabled = !reply.canFreeze;
    materialStatus(
      reply.canFreeze ? '两份资料已核对，可以冻结。' : '仍需一份可读 PDF 和一份可读文本。'
    );
  } catch {
    if (epoch === materialsEpoch) materialStatus('预览未完成，请刷新资料后再试。');
  }
});
byId('material-freeze').addEventListener('click', async () => {
  if (!materialPreview?.canFreeze || !materialsAvailable() || state.pending || state.submitting)
    return;
  const previewId = materialPreview.previewId;
  const epoch = ++materialsEpoch;
  byId('material-freeze').disabled = true;
  try {
    const receipt = await api<MaterialReceipt>('/api/research-materials/freeze', {
      projectId: activeWorkspace().projectId,
      items: materialSelectors(),
      previewId
    });
    if (epoch !== materialsEpoch) return;
    chosenMaterials = receipt.id;
    materialsReady = receipt.canSubmit;
    materialsEditing = false;
    renderMaterialRows(receipt.items);
    materialStatus('已冻结；尚未提交研究。');
    saveDraft();
  } catch {
    if (epoch === materialsEpoch) {
      materialPreview = undefined;
      materialStatus('未冻结：资料可能已变更，请重新预览。');
    }
  }
  controls();
});
// Explicit references live only in the current composer, never in a saved
// local draft. A pending submission preserves the server tuple, not answer text.
let selectedAnswer: AnswerReference | undefined;
let referencePanel: HTMLElement | undefined;
function chooseAnswer(ref?: AnswerReference, preview?: string) {
  selectedAnswer = ref;
  referencePanel?.remove();
  referencePanel = undefined;
  if (!ref) return;
  const panel = make('div', undefined, 'research-context');
  const summary = preview?.trim().replace(/\s+/g, ' ');
  panel.append(
    make(
      'p',
      summary
        ? '本次仅引用：' + summary.slice(0, 60) + (summary.length > 60 ? '…' : '')
        : '提交结果待确认：已选一条早前回答。'
    )
  );
  panel.append(make('p', '仅作背景，不带入原问题或其他对话。长回答只取开头 1,400 字节。', 'muted'));
  if (!state.pending) {
    const remove = make('button', '取消引用', 'secondary');
    remove.type = 'button';
    remove.addEventListener('click', () => {
      if (state.submitting || state.pending) return;
      chooseAnswer();
      byId('question').focus();
    });
    panel.append(remove);
  }
  byId('composer').prepend(panel);
  referencePanel = panel;
}
function formDraft(): Draft {
  return {
    question: byId('question').value,
    sourceId: byId('source').value,
    ...(chosenMaterials && materialsAvailable() ? { materialSelectionId: chosenMaterials } : {}),
    researchDepth: byId('research-depth').value,
    ...effortField(byId('reasoning-effort').value),
    ...selectedTurnSkill()
  };
}

type Interest = { market: string; code: string; share: string };
type Panel = {
  scope: { items: { fund: Interest; origins: string[] }[] };
  unresolved: number | null;
  versions?: { version: string; asOf: string }[];
  board?: {
    asOf: string;
    version: string;
    covered: number;
    total: number;
    counts: Record<string, number>;
    items: {
      key: string;
      group: string;
      reasons: string[];
      evidence: { id: string; text: string }[];
    }[];
    pending: { source: string; received: string; fund: Interest }[];
  };
};
type HouseholdHome = {
  head: string | null;
  current: { asOf: string } | null;
  baseline: string | null;
  versions: { version: string; asOf: string }[];
  pending: { draft: string; asOf: string; expires: number }[];
};
function householdPanel(scope: string) {
  const dialog = make('dialog');
  dialog.id = 'household-panel';
  dialog.setAttribute('aria-label', '家庭账本');
  const close = make('button', '关闭', 'secondary');
  close.onclick = () => dialog.close();
  const title = make('header');
  title.append(make('h2', '家庭账本'), close);
  const body = make('section'),
    result = make('pre'),
    summary = make('section'),
    notice = make('p', '读取中…', 'muted');
  dialog.append(title, notice, body, summary, result);
  const dismiss = () => {
    if (document.hidden) dialog.close();
  };
  dialog.onclose = () => {
    document.removeEventListener('visibilitychange', dismiss);
    dialog.remove();
  };
  document.addEventListener('visibilitychange', dismiss);
  document.body.append(dialog);
  dialog.showModal();
  const request = <T,>(data: unknown) => api<T>('/api/owner/household', data, 15000, scope);
  function action(text: string, run: () => Promise<void>) {
    const button = make('button', text, 'secondary');
    button.onclick = () => void perform(run);
    return button;
  }
  let busy = false;
  async function perform(run: () => Promise<void>) {
    if (busy) return;
    busy = true;
    summary.replaceChildren();
    result.textContent = '';
    notice.textContent = '正在核对…';
    try {
      await run();
      notice.textContent = '金额单位为分。仅供本人核对，不发送给模型。';
    } catch {
      body.replaceChildren(action('重新读取', open));
      result.textContent = '';
      notice.textContent = '请求未完成，请检查权限、数据格式和版本，重新读取后再操作。';
    } finally {
      busy = false;
    }
  }
  const show = (value: unknown) => {
    const view = value as {
      detail?: {
        month: string;
        income: number;
        expense: number;
        interest: number;
        principal: number;
        knownSavingCents: number;
        complete: boolean;
        missing: string[];
        preferenceDifferenceCents: number | null;
      };
      history?: boolean[];
      totals?: { cashCents: number; debtCents: number };
      balances?: { cashCents: number; debtCents: number };
      overlap?: string[];
      knownSecuritiesCents?: number | null;
      netCents?: number | null;
      coverage?: string;
      mode?: string;
      actualSavingCents?: number;
      plannedSavingCents?: number;
      unexplainedIncludingInteractionsCents?: number | null;
    };
    const line = (s: string) => summary.append(make('p', s));
    const money = (v: number | undefined | null) =>
      v == null
        ? '待核对'
        : (v / 100).toLocaleString('zh-CN', {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2
          }) + ' 元';
    const totals = view.totals ?? view.balances;
    if (totals) line('现金 ' + money(totals.cashCents) + ' · 负债 ' + money(totals.debtCents));
    if (view.coverage) {
      line('证券市值 ' + money(view.knownSecuritiesCents) + ' · 净资产 ' + money(view.netCents));
      if (view.overlap?.length) line('账户重叠，请人工核对 ' + view.overlap.join('、'));
      if (view.coverage === 'manual-only') line('只包含手工数据，未接入持仓。');
      if (view.coverage === 'partial') line('覆盖不完整，仅列已知金额。');
    }
    if (view.detail) {
      const m = view.detail;
      line(m.month + ' · ' + (view.history?.at(-1) ? '已处理' : '待核对'));
      line('收入 ' + money(m.income) + ' · 支出 ' + money(m.expense));
      line('贷款本金 ' + money(m.principal) + ' · 利息 ' + money(m.interest));
      line(
        '已知储蓄 ' + money(m.knownSavingCents) + ' · 较期望 ' + money(m.preferenceDifferenceCents)
      );
      if (!m.complete) line('资料不足，不计算完整储蓄率。待匹配 ' + m.missing.length + ' 项。');
    }
    if (view.mode === 'confirmed') {
      line(
        '计划储蓄 ' +
          money(view.plannedSavingCents) +
          ' · 实际储蓄 ' +
          money(view.actualSavingCents)
      );
      line('未解释差额（含交互影响） ' + money(view.unexplainedIncludingInteractionsCents));
    } else if (view.mode)
      line(
        view.mode === 'plans-only'
          ? '仅比较两版计划，未核对实绩。'
          : '覆盖期或资料不完整，暂不计算实际偏差。'
      );
    result.textContent = JSON.stringify(value, null, 2);
  };
  async function review(draft: string) {
    const view = await request<{ preview?: string }>({ action: 'review', draft });
    if (!view.preview) return open();
    body.replaceChildren(
      make('h3', '复核完整快照'),
      make('p', '确认后追加一个版本，原版保留。请核对下方各行及来源。'),
      action('返回', open),
      action('确认入账', async () => {
        await request({ action: 'confirm', draft, preview: view.preview, confirm: true });
        await open();
      })
    );
    show(view);
  }
  async function open() {
    const home = await request<HouseholdHome>({ action: 'open' });
    body.replaceChildren(make('h3', '已确认版本 · ' + home.versions.length));
    for (const pending of home.pending)
      body.append(action('继续复核 ' + pending.asOf, () => review(pending.draft)));
    const editor = make('textarea');
    editor.setAttribute('aria-label', '账本快照 JSON');
    editor.spellcheck = false;
    editor.value = JSON.stringify(
      home.current ?? {
        from: '',
        asOf: '',
        currency: 'CNY',
        complete: false,
        planVersion: '',
        reason: '',
        balances: [],
        plans: [],
        payments: [],
        desiredSavingCents: null,
        assumptions: null,
        objectives: [],
        uncovered: []
      },
      null,
      2
    );
    const file = make('input');
    file.type = 'file';
    file.accept = '.json';
    file.setAttribute('aria-label', '选择账本 JSON');
    file.onchange = () =>
      void perform(async () => {
        const selected = file.files?.[0];
        if (!selected || selected.size > 16000) throw Error();
        editor.value = JSON.stringify(JSON.parse(await selected.text()), null, 2);
      });
    body.append(
      make('p', '手工填写或导入完整 JSON，代号不授予访问权限。请勿填姓名、证件或银行凭据。'),
      file,
      editor,
      action('预检并保存草稿', async () => {
        const d = await request<{ draft: string }>({
          action: 'prepare',
          input: JSON.parse(editor.value),
          parent: home.head
        });
        body.replaceChildren(
          make('h3', '草稿已保存'),
          action('复核明细', () => review(d.draft)),
          action('返回', open)
        );
        show(d);
      })
    );
    if (!home.versions.length) return;
    function choose(label: string, defaultValue: string | null) {
      const select = make('select');
      select.setAttribute('aria-label', label);
      for (const { version, asOf } of home.versions)
        select.add(new Option(asOf + ' · ' + version.slice(0, 10), version));
      if (defaultValue) select.value = defaultValue;
      select.onchange = () => {
        result.textContent = '';
        summary.replaceChildren();
      };
      return select;
    }
    const active = choose('核对版本', home.head),
      base = choose('对照版本', home.baseline);
    const month = make('input');
    month.type = 'month';
    month.setAttribute('aria-label', '核对月份');
    month.value = home.current?.asOf.slice(0, 7) ?? '';
    const months = make('input');
    months.placeholder = '实绩月份，逗号分隔，留空只比较计划';
    months.setAttribute('aria-label', '实绩月份');
    const snapshots = make('input');
    snapshots.placeholder = '可选持仓版本，逗号分隔';
    snapshots.setAttribute('aria-label', '持仓版本');
    const split = (s: string) =>
      s
        .split(/[,，]/)
        .map((v) => v.trim())
        .filter(Boolean);
    const inspect = (text: string, data: () => unknown) =>
      action(text, async () => {
        show(await request(data()));
        summary.scrollIntoView({ block: 'start' });
      });
    body.append(
      make('h3', '月度核对'),
      active,
      month,
      inspect('查看收支', () => ({ action: 'monthly', version: active.value, month: month.value })),
      inspect('标为已处理', () => ({
        action: 'resolve',
        version: active.value,
        month: month.value,
        handled: true
      })),
      inspect('重新待核', () => ({
        action: 'resolve',
        version: active.value,
        month: month.value,
        handled: false
      })),
      make('h3', '资产和负债'),
      snapshots,
      inspect('查看总览', () => ({
        action: 'overview',
        version: active.value,
        holdings: split(snapshots.value)
      })),
      make('h3', '复盘 · 对照版本'),
      base,
      months,
      inspect('比较两版', () => ({
        action: 'compare',
        original: base.value,
        current: active.value,
        months: split(months.value)
      })),
      action('确认将核对版本设为基线', async () => {
        await request({ action: 'baseline', version: active.value, confirm: true });
        await open();
      })
    );
  }
  void perform(open);
}

function portfolioPanel(scope: string) {
  const dialog = make('dialog');
  dialog.id = 'portfolio-panel';
  dialog.setAttribute('aria-label', '自选与复盘');
  const close = make('button', '关闭', 'secondary');
  close.onclick = () => dialog.close();
  const header = make('header');
  header.append(make('h2', '自选与复盘'), close);
  const body = make('section');
  dialog.append(header, body);
  const hide = () => {
    if (document.hidden) dialog.close();
  };
  dialog.onclose = () => {
    document.removeEventListener('visibilitychange', hide);
    dialog.remove();
  };
  document.addEventListener('visibilitychange', hide);
  document.body.append(dialog);
  dialog.showModal();
  let busy = false;
  async function refresh(request: unknown) {
    if (busy) return;
    busy = true;
    body.replaceChildren(make('p', '读取中…'));
    try {
      const data = await api<Panel>('/api/owner/portfolio/panel', request, 12000, scope);
      if (!dialog.open) return;
      body.replaceChildren(make('p', '自选只记录研究兴趣，不计入持仓金额或风险权重。', 'muted'));
      const form = make('form'),
        market = make('select'),
        code = make('input'),
        share = make('input');
      market.setAttribute('aria-label', '市场');
      for (const name of ['SSE', 'SZSE', 'CN-OTC', 'HKEX']) market.add(new Option(name, name));
      code.placeholder = '基金代码';
      code.required = true;
      code.pattern = '[0-9]{5,6}';
      code.setAttribute('aria-label', '基金代码');
      share.placeholder = '份额类别';
      share.required = true;
      share.setAttribute('aria-label', '份额类别');
      share.maxLength = 12;
      form.append(market, code, share, make('button', '加入自选'));
      form.onsubmit = (e) => {
        e.preventDefault();
        void refresh({
          action: 'add',
          fund: { market: market.value, code: code.value, share: share.value.trim().toUpperCase() }
        });
      };
      body.append(form, make('h3', '研究范围 · ' + data.scope.items.length));
      if (data.unresolved === null)
        body.append(make('p', '持仓未授权或不可用，仅显示自选。', 'muted'));
      else if (data.unresolved)
        body.append(make('p', data.unresolved + ' 项持仓缺少明确市场或份额，暂未合并。', 'muted'));
      for (const { fund, origins } of data.scope.items) {
        const line = make(
          'p',
          fund.market +
            ' ' +
            fund.code +
            ' ' +
            fund.share +
            ' · ' +
            origins.map((x) => (x === 'manual' ? '手动自选' : '已确认持仓')).join('、')
        );
        if (origins.includes('manual')) {
          const remove = make('button', '移除自选', 'secondary');
          remove.onclick = () => void refresh({ action: 'remove', fund });
          line.append(remove);
        }
        body.append(line);
      }
      const b = data.board;
      if (!b) {
        body.append(make('p', '暂无获准查看的复盘报告。', 'muted'));
        return;
      }
      const versions = make('select');
      versions.setAttribute('aria-label', '复盘日期');
      for (const v of data.versions ?? [])
        versions.add(new Option(v.asOf + ' · ' + v.version, v.version));
      versions.value = b.version;
      versions.onchange = () => void refresh({ action: 'view', version: versions.value });
      body.append(make('h3', '复盘 · 资料覆盖 ' + b.covered + ' / ' + b.total), versions);
      const labels: Record<string, string> = {
        review: '需核对',
        changed: '已有变化',
        unchanged: '无变化',
        insufficient: '资料不足',
        breach: '硬约束超限'
      };
      for (const group of ['review', 'changed', 'unchanged', 'insufficient']) {
        body.append(make('h4', labels[group] + ' · ' + b.counts[group]));
        for (const r of b.items.filter((r) => r.group === group)) {
          const details = make('details');
          details.append(
            make('summary', r.key + ' · ' + r.reasons.map((k) => labels[k]).join('、'))
          );
          for (const source of r.evidence)
            details.append(make('strong', source.id), make('pre', source.text));
          body.append(details);
        }
      }
      for (const arrival of b.pending)
        body.append(
          make(
            'p',
            '待复核 · ' + arrival.fund.code + ' · ' + arrival.source + ' · ' + arrival.received
          )
        );
    } catch {
      body.replaceChildren(make('p', '未能读取或修改自选，请核对登录、市场、代码和份额。'));
    } finally {
      busy = false;
    }
  }
  void refresh({ action: 'view' });
}
type LocalHoldings = {
  status: string;
  message?: string;
  answer?: string;
  scopeLabel?: string;
  snapshots?: {
    asOf: string;
    currency: string;
    versionId: string;
    complete: boolean;
    missingValue: number;
    missingUnits: number;
    missingNav: number;
  }[];
  rows?: { accountId: string; fundCode: string; units: string | null; valueCents: number | null }[];
  changes?: { rowId: string; shareDelta: string | null; totalDeltaCents: number | null }[];
};
async function localHoldings(question: string, scope: string) {
  const data = await api<LocalHoldings>('/api/owner/portfolio/query', { question }, 12000, scope);
  if (data.status !== 'available') {
    message(data.message ?? '无法读取持仓，未调用模型。');
    return;
  }
  const dialog = make('dialog');
  dialog.id = 'private-holdings';
  dialog.setAttribute('aria-label', '本地持仓核对');
  const header = make('header'),
    close = make('button', '关闭', 'secondary');
  close.type = 'button';
  close.onclick = () => dialog.close();
  header.append(make('h2', '已确认持仓'), close);
  dialog.append(
    header,
    make('p', '仅本机核对 · ' + data.scopeLabel + ' · 未调用模型', 'muted'),
    make('p', data.answer)
  );
  const money = (v: number | null) => (v === null ? '金额未知' : (v / 100).toFixed(2) + ' 元');
  const list = make('ul');
  for (const r of data.rows ?? [])
    list.append(
      make(
        'li',
        r.accountId +
          ' · ' +
          r.fundCode +
          ' · ' +
          (r.units ?? '未知') +
          ' 份 · ' +
          money(r.valueCents)
      )
    );
  for (const r of data.changes ?? [])
    list.append(
      make(
        'li',
        r.rowId +
          ' · 份额变化 ' +
          (r.shareDelta ?? '未知') +
          ' · 金额变化 ' +
          money(r.totalDeltaCents)
      )
    );
  dialog.append(list);
  for (const v of data.snapshots ?? []) {
    dialog.append(
      make(
        'p',
        v.asOf +
          ' · ' +
          v.currency +
          ' · ' +
          (v.complete ? '完整' : '部分') +
          ' · 缺金额 ' +
          v.missingValue +
          '、缺份额 ' +
          v.missingUnits +
          '、缺净值 ' +
          v.missingNav
      ),
      make('code', v.versionId)
    );
  }
  const dismiss = () => {
    if (document.hidden) dialog.close();
  };
  dialog.onclose = () => {
    document.removeEventListener('visibilitychange', dismiss);
    dialog.remove();
  };
  document.addEventListener('visibilitychange', dismiss);
  document.body.append(dialog);
  dialog.showModal();
}
function saveDraft(draft = formDraft(), id = state.conversation) {
  if (!state.workspace) return;
  try {
    if (state.workspace.usageScope && privateHoldingIntent(draft.question)) {
      window.localStorage.removeItem(draftKey(id));
      return;
    }
    if (
      draft.question ||
      draft.materialSelectionId ||
      ['standard', 'deep'].includes(draft.researchDepth ?? '') ||
      draft.reasoningEffort ||
      draft.chartSkill ||
      (draft.skillId && draft.skillId !== 'auto') ||
      draft.sourceId !== activeWorkspace().sources[0]?.id
    ) {
      window.localStorage.setItem(draftKey(id), JSON.stringify(draft));
    } else window.localStorage.removeItem(draftKey(id));
  } catch {
    /* Browser storage is optional; don't block a normal submission. */
  }
}
function readDraft(id = state.conversation): Draft | null {
  try {
    return JSON.parse(window.localStorage.getItem(draftKey(id)) ?? 'null');
  } catch {
    return null;
  }
}
function restoreDraft() {
  chooseAnswer(
    state.pending?.conversationId === state.conversation
      ? state.pending.input.answerReference
      : undefined
  );
  const draft =
    state.pending?.conversationId === state.conversation ? state.pending.input : readDraft();
  byId('question').value = typeof draft?.question === 'string' ? draft.question.slice(0, 3000) : '';
  byId('source').value =
    activeWorkspace().sources.find((s) => s.id === draft?.sourceId)?.id ??
    activeWorkspace().sources[0]?.id ??
    '';
  byId('research-depth').value =
    !byId('research-depth-picker').hidden &&
    draft?.researchDepth &&
    ['standard', 'deep'].includes(draft.researchDepth)
      ? draft.researchDepth
      : 'auto';
  byId('reasoning-effort').value = requestedEffort(draft?.reasoningEffort) ?? '';
  const skill = draft?.chartSkill ?? draft?.skillId ?? '';
  byId('chart-skill').value =
    !byId('chart-skill-picker').hidden &&
    Array.from(byId('chart-skill').options ?? []).some((option) => option.value === skill)
      ? skill
      : '';
  updateChartSkillLabel();
  updateSettingsLabel();
  void restoreMaterials(draft?.materialSelectionId);
}
function clearMatchingDraft({ conversationId, input }: PendingTurn) {
  const saved = readDraft(conversationId);
  if (
    saved?.question !== input.question ||
    saved?.materialSelectionId !== input.materialSelectionId ||
    saved?.chartSkill !== input.chartSkill ||
    (saved?.skillId ?? 'auto') !== (input.skillId ?? 'auto') ||
    saved?.reasoningEffort !== input.reasoningEffort ||
    (ownerMode() && (saved?.researchDepth ?? 'auto') !== (input?.researchDepth ?? 'auto')) ||
    (!ownerMode() &&
      !input.attachmentId &&
      !input.materialSelectionId &&
      saved?.sourceId !== input.sourceId)
  )
    return;
  try {
    window.localStorage.removeItem(draftKey(conversationId));
  } catch {
    /* Browser storage is optional. */
  }
}
function fallbackTitle(id: string) {
  return '会话 · ' + id.slice(-6);
}
const liveMode = () => state.workspace?.mode === 'live-research';
const ownerMode = () => liveMode() && state.workspace?.liveNotice?.freeform === true;
function confirmLive(pdf: boolean, frozen = false) {
  const budget = activeWorkspace().liveNotice!.maxModelCallsPerRun;
  const publicSofrDate = activeWorkspace().liveNotice!.publicSofrDate;
  if (publicSofrDate)
    return window.confirm(
      '将向配置的模型发送本次问题，并读取纽约联储 ' +
        publicSofrDate +
        ' 的公开 SOFR。最多调用模型 ' +
        budget +
        ' 次，可能计费。请勿提交敏感信息。确定继续？'
    );
  const material = frozen
    ? '已冻结的 PDF 和文本摘录'
    : pdf
      ? '所附 PDF 的文本摘录'
      : '所选演练资料';
  return window.confirm(
    '将向启动时配置的真实模型发送本次问题，并提供' +
      material +
      '。' +
      '该任务最多调用模型 ' +
      budget +
      ' 次，费用由提供方计收。请勿输入敏感或未经授权的信息。确定继续？'
  );
}
function isUnknownRun(message: Turn) {
  return /UNKNOWN|MISSING/.test(message.code ?? '');
}
function canActOnRun(message: Turn) {
  return (
    message.status === 'active' &&
    !isUnknownRun(message) &&
    (!ownerMode() || message.sourceId === null || message.attachment)
  );
}
function stopKey(conversationId: string, message: Turn) {
  return JSON.stringify([conversationId, message.id, message.runId]);
}
function activeStopTarget() {
  const conversationId = state.conversation;
  if (!conversationId || state.detail?.id !== conversationId) return null;
  const workers = state.detail.messages.filter((message) => message.working);
  if (workers.length !== 1) return null; // An ambiguous Run cannot be stopped by guesswork.
  const [message] = workers;
  if (!canActOnRun(message) || !message.id || !message.runId) return null;
  return {
    conversationId,
    messageId: message.id,
    key: stopKey(conversationId, message),
    selection: state.selection
  };
}
async function stopCurrentRun() {
  const target = activeStopTarget();
  if (!target || state.stopping.has(target.key)) return;
  const stillSelected = () =>
    state.conversation === target.conversationId && state.selection === target.selection;
  state.stopping.set(target.key, target);
  message();
  controls();
  try {
    await api(
      '/api/conversations/' +
        encodeURIComponent(target.conversationId) +
        '/messages/' +
        encodeURIComponent(target.messageId) +
        '/cancel',
      {}
    );
  } catch {
    state.stopping.delete(target.key);
    if (stillSelected()) message('未能确认停止，请查看当前任务状态；可在仍运行时重试。');
  }
  if (!stillSelected()) return;
  controls();
  try {
    await refresh();
  } catch {
    scheduleRefresh();
  } // Keep the pending state until a fresh Run view, not the POST alone.
}
const memoryLink = byId('owner-memory-link');
let memoryScrollTop = 0;
const memoryView = mountOwnerMemory({
  root: byId('owner-memory-page'),
  ...(timelineOriginalScope
    ? {
        request: (method, path, payload) =>
          requestOwnerMemory(method, path, payload, workspaceFetch)
      }
    : {}),
  navigate(open) {
    const main = byId('main'),
      pane = byId('reading-pane');
    if (open) {
      if (main.dataset.ownerMemory !== 'true') memoryScrollTop = pane.scrollTop;
      main.dataset.ownerMemory = 'true';
      memoryLink.setAttribute('aria-current', 'page');
      setEvidenceOpen(false);
      if (compactHistory()) setHistoryOpen(false);
      pane.scrollTop = 0;
    } else {
      delete main.dataset.ownerMemory;
      memoryLink.removeAttribute('aria-current');
      pane.scrollTop = memoryScrollTop;
    }
  }
});
memoryLink.addEventListener('click', () => {
  if (scheduleSaving) return;
  leaveSchedule();
  memoryView.show();
});
function syncOwnerMemory() {
  const available = ownerMode() && state.workspace?.capabilities?.includes('owner-memory');
  memoryLink.hidden = !available;
  memoryLink.disabled = Boolean(state.submitting);
  memoryView.setScope(available ? activeWorkspace().projectId : null);
}
let home: ReturnType<typeof mountHomeRecommendations> | undefined;
let homeScope: string | undefined;
let homeChat: { prompt: string; ref: RecommendationRef } | undefined;
const homeEnabled = () =>
  ownerMode() && state.workspace?.capabilities?.includes('home-recommendations');
function homeBlocked() {
  return Boolean(
    state.submitting ||
    state.pending ||
    state.loading ||
    state.loadFailed ||
    state.detail?.messages.length ||
    byId('question').value.trim() ||
    byId('pdf-file').files?.length ||
    byId('chart-skill').value
  );
}
function startHome(card: Card, ref: RecommendationRef) {
  if (
    !homeEnabled() ||
    homeBlocked() ||
    scheduleMode() ||
    byId('main').dataset.ownerMemory === 'true'
  )
    return;
  if (card.action === 'schedule') {
    if (canEditDaily() && activeWorkspace().capabilities.includes('home-recommendations-schedule'))
      void openScheduleEditor({ mode: 'create', homeAction: { prompt: card.prompt, ref } });
    return;
  }
  byId('question').value = card.prompt;
  homeChat = { prompt: card.prompt, ref };
  byId('composer').requestSubmit();
}
function syncHome() {
  const scope = homeEnabled() ? activeWorkspace().projectId : undefined;
  if (homeScope !== scope) {
    home?.dispose();
    homeScope = scope;
    homeChat = undefined;
    home = scope ? mountHomeRecommendations(byId('intro'), api, startHome) : undefined;
  }
  home?.setBlocked(homeBlocked());
}
function confirmHomeChat(
  pending: PendingTurn,
  turn?: { id: string; runId?: string; status?: string }
) {
  if (
    pending.homeRef &&
    turn?.id === pending.input.messageId &&
    turn.runId &&
    (turn.status === 'active' || turn.status === 'completed')
  )
    void home?.accepted(pending.homeRef, {
      kind: 'chat',
      conversationId: pending.conversationId,
      messageId: turn.id,
      runId: turn.runId
    });
}
function controls() {
  syncHome();
  syncOwnerMemory();
  syncScheduleManagement();
  const loading = byId('conversation-state'),
    loadingText = byId('conversation-state-text');
  loading.hidden = !state.loading && !state.loadFailed;
  loading.dataset.loading = String(Boolean(state.loading));
  const status =
    state.loading === 'sent'
      ? '已发送，正在载入消息…'
      : state.loading
        ? '正在加载对话…'
        : state.loadFailed
          ? '暂时无法加载对话。'
          : '';
  if (loadingText.textContent !== status) loadingText.textContent = status;
  byId('conversation-retry').hidden = !state.loadFailed;
  byId('transcript').setAttribute('aria-busy', String(Boolean(state.loading)));
  byId('send-feedback').hidden = !state.sending;
  const working = state.detail?.messages.some((m) => m.working);
  const target = activeStopTarget(),
    stopping = target && state.stopping.has(target.key);
  const stop = byId('stop'),
    send = byId('send');
  stop.setAttribute('aria-disabled', String(Boolean(stopping)));
  stop.title = stopping ? '正在停止…' : '停止研究';
  stop.setAttribute('aria-label', stop.title);
  send.hidden = Boolean(target) && !state.sending;
  stop.hidden = !target || state.sending;
  send.dataset.sending = String(state.sending);
  byId('send').disabled =
    state.submitting ||
    Boolean(state.loading) ||
    state.loadFailed ||
    working === true ||
    (!state.pending && (materialsEditing || (!!chosenMaterials && !materialsReady))) ||
    !state.workspace;
  send.title = state.sending
    ? '正在发送…'
    : state.pending
      ? '重试原提交'
      : liveMode()
        ? '提交真实模型'
        : '提交演练';
  send.setAttribute('aria-label', send.title);
  send.dataset.retry = String(Boolean(state.pending));
  byId('question').readOnly = Boolean(state.submitting || state.pending);
  const materialBusy = Boolean(state.submitting || state.pending);
  for (const field of materialFields()) field.disabled = materialBusy;
  byId('material-preview').disabled = materialBusy;
  byId('material-freeze').disabled =
    materialBusy || !materialPreview?.canFreeze || !!chosenMaterials;
  byId('material-clear').disabled = materialBusy;
  byId('pdf-file').disabled = materialBusy || materialsEditing || !!chosenMaterials;
  byId('research-depth').disabled = Boolean(state.submitting || state.pending);
  byId('reasoning-effort').disabled = Boolean(state.submitting || state.pending);
  byId('chart-skill-clear').disabled = Boolean(state.submitting || state.pending);
  byId('chart-skill').disabled = Boolean(state.submitting || state.pending);
  byId('source').disabled = Boolean(
    state.submitting || state.pending || byId('pdf-file').files?.[0]
  );
  byId('new').disabled = Boolean(state.submitting || state.pending);
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-reuse-question]')) {
    b.disabled = Boolean(state.submitting || state.pending || byId('question').value.trim());
  }
  for (const b of byId('conversation-list').querySelectorAll('button')) {
    b.disabled = Boolean(
      state.submitting || (state.pending && b.dataset.conversation !== state.conversation)
    );
  }
}
function refreshHistory() {
  const list = byId('conversation-list');
  list.replaceChildren();
  const query = byId('history-search').value.normalize('NFKC').trim().toLowerCase();
  const shown = activeWorkspace().conversations.filter((c) =>
    [c.title, c.id, fallbackTitle(c.id)].join(' ').normalize('NFKC').toLowerCase().includes(query)
  );
  const empty = byId('history-empty');
  empty.hidden = shown.length > 0;
  empty.textContent = query ? '没找到匹配的会话' : '还没有会话';
  for (const c of shown) {
    const li = make('li'),
      b = make('button', c.title || fallbackTitle(c.id), 'secondary');
    b.type = 'button';
    b.dataset.conversation = c.id;
    b.setAttribute('aria-current', c.id === state.conversation ? 'true' : 'false');
    b.addEventListener('click', () => select(c.id).catch(failed));
    li.append(b);
    list.append(li);
  }
}
async function refreshHistoryOrder() {
  const current = state.workspace;
  if (!current) return;
  const latest = await api<Workspace>('/api/workspace');
  if (state.workspace !== current || latest.projectId !== current.projectId) return;
  current.conversations = latest.conversations;
  refreshHistory();
  controls();
}
const workbench = {
  desktopHistory: true,
  compactHistory: false,
  desktopEvidence: false,
  lastCitation: null as HTMLElement | null
};
const compactHistory = () => window.matchMedia('(max-width:700px)').matches;
const compactEvidence = () => window.matchMedia('(max-width:930px)').matches;
const panelExpanded = (id: string) => byId(id).getAttribute('aria-expanded') === 'true';
function preserveReadingAnchor(layout: () => void) {
  const pane = byId('reading-pane'),
    bounds = pane.getBoundingClientRect();
  const anchor = [...pane.querySelectorAll('.question,.markdown-body > *,.turn-actions')].find(
    (node) => {
      const box = node.getBoundingClientRect();
      return box.bottom > bounds.top && box.top < bounds.bottom;
    }
  );
  const top = anchor?.getBoundingClientRect().top;
  layout();
  if (anchor && top !== undefined) pane.scrollTop += anchor.getBoundingClientRect().top - top;
}
function setHistoryOpen(open: boolean) {
  workbench[compactHistory() ? 'compactHistory' : 'desktopHistory'] = open;
  byId('history').hidden = !open;
  byId('history-toggle').setAttribute('aria-expanded', String(open));
  byId('workspace').dataset.history = String(open);
}
function setEvidenceOpen(open: boolean) {
  const toggle = byId('evidence-toggle'),
    dialog = byId('mobile-evidence');
  const compact = compactEvidence(),
    desktopOpen = !compact && open;
  if (!compact) workbench.desktopEvidence = open;
  byId('workspace').dataset.evidence = String(desktopOpen);
  byId('desktop-evidence').hidden = !desktopOpen;
  toggle.setAttribute('aria-controls', compact ? 'mobile-evidence' : 'desktop-evidence');
  toggle.setAttribute('aria-expanded', String(open));
  if (compact && open && !dialog.open) dialog.showModal();
  if ((!compact || !open) && dialog.open) dialog.close();
}
function fitComposerPanels() {
  const toolbar = byId('composer-actions');
  const viewport = window.visualViewport;
  const spill = toolbar.getBoundingClientRect().top - (viewport?.offsetTop ?? 0);
  // 6px for the panel-to-toolbar gap, 8px clear of the top of the visible page.
  toolbar.style.setProperty('--composer-panel-room', Math.max(44, Math.floor(spill) - 14) + 'px');
}
function initWorkbench() {
  const historyMedia = window.matchMedia('(max-width:700px)');
  const evidenceMedia = window.matchMedia('(max-width:930px)');
  const sync = () => {
    setHistoryOpen(historyMedia.matches ? workbench.compactHistory : workbench.desktopHistory);
    setEvidenceOpen(
      evidenceMedia.matches ? byId('mobile-evidence').open : workbench.desktopEvidence
    );
  };
  historyMedia.addEventListener('change', sync);
  evidenceMedia.addEventListener('change', sync);
  sync();
  const viewport = window.visualViewport;
  // The dock may change size as the textarea or permissions disclosure changes.
  if (window.ResizeObserver) {
    const fit = new window.ResizeObserver(fitComposerPanels);
    fit.observe(byId('composer'));
    fit.observe(byId('workspace'));
  }
  if (viewport) {
    const fit = () => {
      const root = document.documentElement;
      const useHeight = compactEvidence() && Math.abs(viewport.scale - 1) < 0.02;
      if (useHeight)
        root.style.setProperty('--workbench-height', Math.floor(viewport.height) + 'px');
      else root.style.removeProperty('--workbench-height');
      root.dataset.shortViewport = String(useHeight && viewport.height <= 550);
      root.dataset.veryShortViewport = String(useHeight && viewport.height <= 380);
      fitComposerPanels();
    };
    viewport.addEventListener('resize', fit);
    evidenceMedia.addEventListener('change', fit);
    fit();
  }
}
function showEvidence(source: Evidence, index: number, trigger: HTMLElement) {
  const node = byId('evidence-template').content.cloneNode(true) as DocumentFragment;
  node.querySelector('h3')!.textContent =
    '来源 [' + index + ']' + (source.pdfPage ? ' · PDF 第 ' + source.pdfPage + ' 页' : '');
  node.querySelector('pre')!.textContent = source.text;
  node.querySelector('small')!.textContent = source.sha256 ? 'SHA-256 ' + source.sha256 : '';
  byId('desktop-evidence-content').replaceChildren(node.cloneNode(true));
  byId('mobile-evidence-content').replaceChildren(node);
  byId('desktop-evidence').dataset.selected = 'true';
  workbench.lastCitation = trigger;
  preserveReadingAnchor(() => setEvidenceOpen(true));
}
function resetEvidence() {
  byId('desktop-evidence').dataset.selected = 'false';
  for (const id of ['desktop-evidence-content', 'mobile-evidence-content']) {
    byId(id).replaceChildren(make('p', '点击回答中的来源，即可查看原文。', 'muted'));
  }
  workbench.lastCitation = null;
  if (byId('mobile-evidence').open) setEvidenceOpen(false);
}
function progressContent(target: HTMLElement, value: Progress, entry: ProgressEntry) {
  // A native disclosure changes .open synchronously; its toggle event may
  // still be queued when either poll replaces this DOM.
  if (entry.technicalDetails) entry.technicalOpen = entry.technicalDetails.open;
  entry.technicalDetails = null;
  target.replaceChildren();
  const statusNote = (
    {
      recoverable: '处理已中断，可继续原任务。',
      interrupted: '处理已中断，请先核对原任务状态。',
      cancelled: '任务已取消。',
      disconnected: '进度连接已断开，任务状态待核对。'
    } as Record<string, string>
  )[value.execution ?? ''];
  if (statusNote) target.append(make('p', statusNote, 'muted'));
  if (value.execution === 'disconnected') return;
  if (value?.researchIntent === 'deep' || value?.researchIntent === 'research')
    target.append(
      make(
        'p',
        value.researchIntent === 'deep' ? '当前模式：深度研究' : '当前模式：资料查证',
        'muted'
      )
    );
  const deep = value?.deepProgress;
  const label = (
    {
      'awaiting-first-proposal': '等待首轮研究',
      collecting: '正在查找原始资料',
      'sources-checked': '已完成来源查询，暂无可用原文',
      'originals-read': '已读取原始资料',
      'delivery-unverified': '运行结束，正文尚未核验',
      delivered: '正文已保存并读回',
      stopped: '研究已停止'
    } as Record<string, string>
  )[deep?.phase ?? ''];
  if (label && deep)
    target.append(
      make(
        'p',
        label +
          ' · 已读取原文条目 ' +
          deep.originalsRead +
          (deep.unavailableSourceChecks
            ? ' · 无可用原文的查询 ' + deep.unavailableSourceChecks + ' 次'
            : ''),
        'muted'
      )
    );
  if (!value || value.status !== 'available' || !value.steps?.length) {
    target.append(
      make(
        'p',
        value?.status === 'unavailable' ? '暂未读到可显示的研究记录。' : '尚无已记录的步骤。',
        'muted'
      )
    );
    return;
  }
  if ((value.omitted ?? 0) > 0) target.append(make('p', '仅展示最近的步骤。', 'muted'));
  const sequence = make('details');
  sequence.open = entry.technicalOpen ?? false;
  entry.technicalDetails = sequence;
  sequence.append(make('summary', '查看技术步骤'));
  const list = make('ol');
  for (const step of value.steps) list.append(make('li', step.label));
  sequence.append(list);
  target.append(sequence);
}
async function loadProgress(conversation: string, entry: ProgressEntry, message: Turn) {
  if (entry.loading || (!message.working && entry.cachedTerminal)) return;
  entry.loading = true;
  try {
    const path =
      '/api/conversations/' +
      encodeURIComponent(conversation) +
      '/messages/' +
      encodeURIComponent(message.id) +
      '/progress';
    let value: Progress;
    let nextCursor: string | null = null;
    if (state.workspace?.capabilities.includes('run-progress@1')) {
      const page = await api<ProgressPage>(
        path + '/events' + (entry.cursor ? '?after=' + encodeURIComponent(entry.cursor) : '')
      );
      if (page.schemaVersion !== 'run-progress@1') throw Error('UNSUPPORTED_PROGRESS');
      const previous = page.mode === 'delta' ? (entry.data?.steps ?? []) : [];
      value = {
        status: page.snapshot.status,
        execution:
          page.snapshot.execution === 'recoverable' && !message.recoveryAction
            ? 'interrupted'
            : page.snapshot.execution,
        steps: [...previous, ...page.events].slice(-80),
        omitted: page.snapshot.omitted,
        researchIntent: message.effectiveResearchIntent,
        deepProgress: message.deepProgress
      };
      nextCursor = page.cursor;
    } else {
      value = await api<Progress>(path);
    }
    if (state.conversation !== conversation || state.progress.get(message.id) !== entry) return;
    entry.data = value;
    entry.cursor = nextCursor;
    entry.cachedTerminal =
      ['completed', 'failed', 'cancelled'].includes(message.status) &&
      value.status === 'available' &&
      (!value.execution || value.execution === message.status);
    if (entry.content?.isConnected) progressContent(entry.content, value, entry);
  } catch {
    if (
      state.conversation === conversation &&
      state.progress.get(message.id) === entry &&
      entry.content?.isConnected
    )
      progressContent(
        entry.content,
        { execution: message.status === 'cancelled' ? 'cancelled' : 'disconnected' },
        entry
      );
  } finally {
    entry.loading = false;
  }
}
function progressDetails(message: Turn, context: HTMLElement) {
  const details = make('details', undefined, 'research-progress');
  const content = make('div', undefined, 'research-progress-body');
  const conversation = state.conversation!;
  const entry = state.progress.get(message.id) ?? { open: false };
  if (entry.details) entry.open = entry.details.open;
  entry.details = details;
  entry.content = content;
  state.progress.set(message.id, entry);
  details.append(make('summary', '研究进度'));
  if (context.childElementCount) details.append(context);
  details.append(content);
  progressContent(
    content,
    { ...entry.data, ...(message.deepProgress ? { deepProgress: message.deepProgress } : {}) },
    entry
  );
  details.open = entry.open;
  details.addEventListener('toggle', () => {
    if (!details.isConnected || entry.details !== details) return;
    entry.open = details.open;
    if (details.open) void loadProgress(conversation, entry, message);
  });
  if (details.open) void loadProgress(conversation, entry, message);
  return details;
}
function originalWebLink(href: string, pdf = false) {
  if (typeof href !== 'string') return null;
  try {
    const url = new URL(href);
    return url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !href.includes('#') &&
      (!href.includes('?') || (pdf && publicPdfNavigationQuery(url)))
      ? url
      : null;
  } catch {
    return null;
  }
}
function readSourcesContent(target: HTMLElement, value?: ReadSourceReply) {
  target.replaceChildren();
  if (!value) {
    target.append(make('p', '正在读取这条回答已保存的网页记录。', 'muted'));
    return;
  }
  const note = (
    {
      none: '没有查到本次已读取的网页原文。搜索预览不算原文。',
      partial: '仅显示仍可核对的网页摘录，记录不完整。',
      unavailable: '暂时无法核对已读取的网页摘录。'
    } as Record<string, string>
  )[value.availability];
  if (note) target.append(make('p', note, 'muted'));
  const publicData = value.publicData;
  if (publicData && /^\d{4}-\d{2}-\d{2}$/.test(publicData.requestedOn)) {
    const date = publicData.requestedOn;
    const official =
      'https://markets.newyorkfed.org/api/rates/secured/sofr/search.json?startDate=' +
      date +
      '&endDate=' +
      date;
    if (publicData.source === official) {
      const link = make('a', '纽约联储 · SOFR 原始数据');
      link.href = official;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      target.append(link);
      const available =
        publicData.status === 'available' &&
        typeof publicData.value === 'string' &&
        /^-?\d+(?:\.\d+)?$/.test(publicData.value);
      target.append(
        make('p', date + (available ? '：' + publicData.value + '%' : '：未读到可用观测值。'))
      );
    }
  }
  for (const source of Array.isArray(value.readSources) ? value.readSources : []) {
    const pdf =
      source?.kind === 'web-pdf-original-page' || source?.kind === 'web-pdf-original-cell@1';
    if (
      (!pdf && source?.kind !== 'web-original-excerpt') ||
      typeof source.text !== 'string' ||
      !Number.isSafeInteger(source.page) ||
      source.page < 1 ||
      !Number.isSafeInteger(source.pages) ||
      source.pages < source.page
    )
      continue;
    const url = originalWebLink(source.url, pdf);
    if (!url) continue;
    let parent: HTMLElement | null = target;
    if (pdf) {
      parent = target.querySelector('.linked-pdf-records');
      if (!parent) {
        parent = make('section', undefined, 'linked-pdf-records');
        parent.append(make('h4', '公开 PDF 原文页'));
        target.append(parent);
      }
    }
    const excerpt = make('details', undefined, 'web-source-excerpt');
    excerpt.append(
      make(
        'summary',
        url.hostname +
          (pdf ? ' · PDF 物理页 ' : ' · 原文摘录 ') +
          source.page +
          '/' +
          source.pages +
          (pdf ? (source.cited ? ' · 已引用' : ' · 已读，未引用') : '')
      )
    );
    const link = make('a', pdf ? '打开来源 PDF（可能更新）' : '打开原网页');
    if (pdf) url.hash = 'page=' + source.page;
    link.href = url.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.referrerPolicy = 'no-referrer';
    excerpt.append(link);
    if (source.kind === 'web-pdf-original-cell@1' && source.cell)
      excerpt.append(
        make(
          'p',
          [source.cell.caption, source.cell.rowLabel, source.cell.header, source.cell.unit].join(
            ' · '
          )
        )
      );
    excerpt.append(make('pre', source.text, 'web-source-text'));
    parent.append(excerpt);
  }
  if (!target.childElementCount)
    target.append(make('p', '暂时无法核对已读取的网页摘录。', 'muted'));
}
async function loadReadSources(entry: SourcesEntry) {
  if (entry.loading || typeof entry.project !== 'string' || !entry.project) return;
  const identity = () =>
    state.workspace?.projectId === entry.project &&
    state.conversation === entry.conversation &&
    state.selection === entry.selection &&
    state.readSources.get(entry.messageId) === entry;
  entry.loading = true;
  try {
    const value = await api<ReadSourceReply>(
      '/api/conversations/' +
        encodeURIComponent(entry.conversation) +
        '/messages/' +
        encodeURIComponent(entry.messageId) +
        '/sources'
    );
    if (!identity()) return;
    entry.value =
      value?.projectId === entry.project &&
      value.messageId === entry.messageId &&
      value.conversationId === entry.conversation
        ? value
        : { availability: 'unavailable' };
  } catch {
    if (identity()) entry.value = { availability: 'unavailable' };
  } finally {
    entry.loading = false;
    if (identity() && entry.open && entry.content?.isConnected)
      readSourcesContent(entry.content, entry.value);
    if (identity() && entry.inline?.length) hydrateInlineCitations(entry);
  }
}
function hydrateInlineCitations(entry: SourcesEntry) {
  for (const [span, ref, number] of entry.inline ?? []) {
    const row = (Array.isArray(entry.value?.readSources) ? entry.value.readSources : []).find(
      (source) =>
        source?.cited === true &&
        typeof source.text === 'string' &&
        (source.citationRef === ref ||
          (['web-pdf-original-page', 'web-pdf-original-cell@1'].includes(source.kind) &&
            'PDF:' + source.id === ref))
    );
    const pdf = ['web-pdf-original-page', 'web-pdf-original-cell@1'].includes(row?.kind ?? '');
    const url =
      row &&
      (!pdf || (Number.isSafeInteger(row.page) && row.page > 0)) &&
      originalWebLink(row.url, pdf);
    if (!url) {
      span.textContent = entry.value ? '［来源未能核对］' : '［核对中］';
      continue;
    }
    if (pdf) url.hash = 'page=' + row.page;
    const link = make('a', '[' + number + ']', 'inline-source');
    link.href = url.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.referrerPolicy = 'no-referrer';
    link.title = pdf
      ? '原 PDF 第 ' +
        row.page +
        ' 页' +
        (row.cell ? ' · ' + [row.cell.rowLabel, row.cell.header, row.cell.unit].join(' · ') : '')
      : row.text.slice(0, 140);
    span.replaceChildren(link);
  }
}
function readSourcesDetails(message: Turn, inline: InlineCitation[] = []) {
  const details = make('details', undefined, 'research-progress read-web-sources');
  const content = make('div', undefined, 'research-progress-body');
  let entry = state.readSources.get(message.id);
  if (!entry || entry.selection !== state.selection) {
    entry = {
      project: state.workspace!.projectId,
      conversation: state.conversation!,
      selection: state.selection,
      messageId: message.id,
      open: false
    };
    state.readSources.set(message.id, entry);
  }
  entry.content = content;
  entry.inline = inline;
  if (inline.length) {
    hydrateInlineCitations(entry);
    if (!entry.value) void loadReadSources(entry);
  }
  details.append(
    make(
      'summary',
      state.workspace?.liveNotice?.connectivity?.linkedPdf
        ? '已读网页与 PDF（不等于已引用）'
        : '已读网页（不等于已引用）'
    ),
    content
  );
  details.open = entry.open;
  if (entry.open) readSourcesContent(content, entry.value);
  details.addEventListener('toggle', () => {
    if (!details.isConnected || entry.content !== content) return;
    const opened = details.open && !entry.open;
    entry.open = details.open;
    if (opened) {
      readSourcesContent(content, entry.value);
      void loadReadSources(entry);
    }
  });
  return details;
}
// Mount the answer first. A bounded frame queue avoids constructing every
// interactive SVG/table before the browser can paint a chart-heavy reply.
let chartFramePending = false,
  chartQueue: ChartBatch[] = [];
function scheduleChartFrame() {
  if (chartFramePending || !chartQueue.length) return;
  chartFramePending = true;
  window.requestAnimationFrame(() => {
    chartFramePending = false;
    while (chartQueue.length) {
      const batch = chartQueue.shift()!;
      if (!batch.container.isConnected || batch.finished()) continue;
      batch.next();
      if (!batch.finished()) chartQueue.push(batch);
      break;
    }
    scheduleChartFrame();
  });
}
function chartAnchorReceipt(node: Element) {
  // Match only a standalone paragraph or a single bullet. Never interpret
  // receipt-like text in a fenced example, a link, a table or normal prose.
  const isParagraph = node.tagName === 'P';
  const singleBullet =
    node.tagName === 'UL' && node.children.length === 1 && node.children[0].tagName === 'LI';
  if (!isParagraph && !singleBullet) return null;
  if (node.querySelector('a,pre,img,table,ul,ol')) return null;
  const text = node.textContent.trim(),
    r =
      /^(?:\[\[CHART:(chart-evidence:sha256:[a-f0-9]{64})\]\]|(chart-evidence:sha256:[a-f0-9]{64}))$/.exec(
        text
      );
  return r?.[1] ?? r?.[2] ?? null;
}
function showAnswerCharts(response: HTMLElement, views: Chart[], blocks: HTMLElement[] = []) {
  const figures: HTMLElement[] = [],
    matched = new Set<number>(),
    byReceipt = new Map<string, Set<number>>(),
    jobs: { chart: Chart; slot: HTMLElement | null }[] = [];
  for (const [i, view] of views.entries())
    for (const series of view.series ?? []) {
      if (!series.receiptId || !/^chart-evidence:sha256:[a-f0-9]{64}$/.test(series.receiptId ?? ''))
        continue;
      if (!byReceipt.has(series.receiptId)) byReceipt.set(series.receiptId, new Set());
      byReceipt.get(series.receiptId)!.add(i);
    }
  for (const block of blocks)
    for (const node of Array.from(block.children)) {
      const receipt = chartAnchorReceipt(node);
      if (!receipt) continue;
      const choices = byReceipt.get(receipt);
      if (choices?.size !== 1) {
        node.replaceWith(make('p', '此处未匹配到唯一的已保存图表。', 'muted'));
        continue;
      }
      const [i] = choices;
      if (matched.has(i)) {
        node.replaceWith(make('p', '此图已在上文展示。', 'muted'));
        continue;
      }
      matched.add(i);
      const slot = make('section', undefined, 'answer-chart-inline');
      slot.setAttribute('aria-busy', 'true');
      slot.append(make('p', '图表加载中…', 'muted'));
      node.replaceWith(slot);
      jobs.push({ chart: views[i], slot });
    }
  const tail = views.filter((_, i) => !matched.has(i));
  let container: HTMLElement | undefined,
    heading: HTMLHeadingElement | undefined,
    tailPainted = 0,
    overview = false;
  if (tail.length) {
    container = make('section', undefined, 'answer-charts');
    heading = make('h3', '图表加载中…');
    container.append(heading);
    // Old answers may have trusted saved charts but no placement instruction.
    // Put those in a separately labeled overview before the first subsection;
    // never guess which chart supports which claim.
    const article = blocks.find((block) =>
      Array.from(block.children).some((node) => /^H[2-6]$/.test(node.tagName))
    );
    const firstSection =
      article && Array.from(article.children).find((node) => /^H[2-6]$/.test(node.tagName));
    if (!matched.size && article && firstSection) {
      overview = true;
      container.className = 'answer-chart-overview';
      article.insertBefore(container, firstSection);
    } else response.append(container);
    container.setAttribute('aria-busy', 'true');
    for (const chart of tail) jobs.push({ chart, slot: null });
  }
  if (!jobs.length) return () => figures;
  let index = 0;
  const finished = () => index >= jobs.length;
  const next = () => {
    const { chart, slot } = jobs[index++];
    try {
      const figure = createFinancialChartView(document, chart);
      figures.push(figure);
      if (slot) slot.replaceChildren(figure);
      else {
        container!.append(figure);
        tailPainted++;
      }
    } catch {
      if (slot) slot.replaceChildren(make('p', '此图暂时无法显示，正文已保留。', 'muted'));
    }
    if (slot) slot.setAttribute('aria-busy', 'false');
    if (finished() && container && heading) {
      container.hidden = !tailPainted;
      heading.textContent =
        (overview ? '图表概览' : matched.size ? '其他图表' : '实际交付图表') +
        ' · ' +
        tailPainted +
        ' 张';
      container.setAttribute('aria-busy', 'false');
    }
  };
  const finish = () => {
    while (!finished()) next();
    return figures;
  };
  if (typeof window.requestAnimationFrame !== 'function') finish();
  else {
    const batch = { container: response, finished, next };
    window.requestAnimationFrame(() => {
      if (response.isConnected && !finished()) {
        chartQueue.push(batch);
        scheduleChartFrame();
      }
    });
  }
  return finish;
}
function renderTurn(m: Turn, settleCharts = false) {
  const article = make('article', undefined, 'turn');
  article.dataset.turnId = m.id;
  const prompt = make('section', undefined, 'turn-prompt');
  prompt.setAttribute('aria-label', '你的问题');
  prompt.append(make('span', '你', 'speaker'), make('p', m.question ?? '问题尚未读回', 'question'));
  const response = make('section', undefined, 'turn-response');
  response.setAttribute('aria-label', '研究助手');
  const header = make('div', undefined, 'turn-header');
  const isUnknown = isUnknownRun(m);
  const status = isUnknown
    ? '结果未知'
    : m.working
      ? (phaseLabels[m.phase ?? ''] ?? '处理中')
      : (statusLabels[m.status] ?? '状态待核对');
  const badge = make(
    'span',
    status,
    m.status === 'completed' && !isUnknown && !m.working ? 'visually-hidden' : 'state'
  );
  header.append(make('h2', '研究助手', 'speaker'), badge);
  response.append(header);
  const route =
    m.effectiveResearchIntent &&
    {
      deep: '深度研究',
      research: '资料查证',
      direct: '普通回答',
      standard: '标准研究'
    }[m.effectiveResearchIntent];
  const requested =
    m.researchDepth && { auto: '自动', standard: '标准研究', deep: '深度研究' }[m.researchDepth];
  const context = make('div', undefined, 'research-context');
  if (requested || route)
    context.append(
      make(
        'p',
        (requested ? '研究模式：' + requested : '') +
          (route ? (requested ? ' · ' : '') + '实际路线：' + route : ''),
        'muted'
      )
    );
  const effort = effortHistory(m.reasoningEffort);
  if (effort) context.append(make('p', effort, 'muted'));
  if (m.attachment)
    prompt.append(
      make('p', 'PDF：' + m.attachment.name + ' · ' + m.attachment.pages + ' 页', 'attachment')
    );
  if (m.frozenMaterials) context.append(make('p', '资料：已冻结的 PDF + 文本', 'attachment'));
  if (m.referencedAnswer)
    prompt.append(
      make(
        'p',
        '本轮仅引用了一条早前回答（版本 ' + m.referencedAnswer.revision + '）。',
        'attachment'
      )
    );
  response.append(progressDetails(m, context));
  if (m.evidenceAssessment === 'unreviewed')
    response.append(make('p', '结论与引文未独立核验。', 'evidence-note muted'));
  const providerFailure = /^PROVIDER_HTTP_(403|429)$/.exec(m.code ?? '');
  if (providerFailure) {
    const guidance =
      providerFailure[1] === '403'
        ? '提供方拒绝访问，请核对账户、地区及模型权限。'
        : '提供方限制了请求，请核对可用额度或频率。';
    response.append(make('p', m.code + ' · ' + guidance + ' 本次未自动重发。', 'warning'));
  }
  if (m.output?.warning) {
    if (m.status === 'completed') {
      const disclosure = make('details', undefined, 'turn-notice');
      disclosure.append(make('summary', '来源与限制'), make('p', m.output.warning, 'muted'));
      response.append(disclosure);
    } else response.append(make('p', m.output.warning, 'warning'));
  }
  const inline: InlineCitation[] = [],
    numbers = new Map<string, number>(),
    imageBlocks: HTMLElement[] = [];
  const canVerifyCitation =
    activeWorkspace().capabilities.includes('read-web-sources') &&
    m.output?.publicationStatus === 'published';
  const registerCitation = (span: HTMLSpanElement, ref: string) => {
    if (!canVerifyCitation) {
      span.textContent = '［来源未能核对］';
      return;
    }
    span.textContent = '［核对中］';
    if (!numbers.has(ref)) numbers.set(ref, numbers.size + 1);
    inline.push([span, ref, numbers.get(ref)!]);
  };
  const renderAnswer = (value: string) => {
    const markdown = m.brief ? dailyBriefMarkdown(value, m.brief.window) : value;
    const block = renderMarkdown(document, markdown, registerCitation);
    imageBlocks.push(block);
    return block;
  };
  const hasSeparateAnswer = m.output?.answer && m.output.answer !== m.output?.report?.text;
  if (hasSeparateAnswer && m.output?.answer) response.append(renderAnswer(m.output.answer));
  if (m.output?.report) {
    response.append(
      make('h3', '已保存的报告', hasSeparateAnswer ? 'report-heading' : 'visually-hidden'),
      renderAnswer(m.output.report.text)
    );
  } else if (m.error || (m.status === 'completed' && !m.output?.answer)) {
    response.append(make('p', '没有读到已保存报告。', 'muted'));
  }
  const sources = make('div', undefined, 'citation-actions');
  for (const [i, source] of (m.output?.sources ?? []).entries()) {
    const label =
      Number.isSafeInteger(source.pdfPage) && (source.pdfPage ?? 0) > 0
        ? 'PDF 第 ' + source.pdfPage + ' 页'
        : '核对来源';
    const citation = make('button', label + ' [' + (i + 1) + ']', 'secondary');
    citation.type = 'button';
    citation.addEventListener('click', () => showEvidence(source, i + 1, citation));
    sources.append(citation);
  }
  if (sources.childElementCount) response.append(sources);
  if (
    activeWorkspace().capabilities.includes('read-web-sources') &&
    m.output?.publicationStatus === 'published'
  )
    response.append(readSourcesDetails(m, inline));
  const finishCharts = showAnswerCharts(response, m.chartViews ?? [], imageBlocks);
  const capture = m.memoryCapture;
  if (capture && ownerMode()) {
    const card = make('section', undefined, 'workspace-memory-receipt');
    card.setAttribute('aria-label', '对话记忆');
    const labels: Record<string, string> = {
      saved: '已保存记忆',
      'confirmation-required': '建议记住',
      disabled: '这条记忆已停用',
      deleted: '这条记忆已删除',
      changed: '这条记忆已在管理页修改',
      'not-saved': '未确认保存记忆'
    };
    if (labels[capture.status]) {
      card.append(make('strong', labels[capture.status]));
      if (typeof capture.body === 'string') card.append(make('p', capture.body));
      if (capture.status === 'confirmation-required') {
        const confirm = make('button', '保存这条记忆', 'secondary');
        confirm.type = 'button';
        const conversation = state.conversation!;
        confirm.addEventListener('click', async () => {
          if (confirm.disabled || state.conversation !== conversation) return;
          confirm.disabled = true;
          try {
            const receipt = await api<MemoryReceipt>(
              '/api/conversations/' +
                encodeURIComponent(conversation) +
                '/messages/' +
                encodeURIComponent(m.id) +
                '/confirm-memory',
              { callId: capture.callId }
            );
            if (state.conversation !== conversation) return;
            const current = state.detail?.messages.find((row) => row.id === m.id);
            if (current && receipt.status !== 'confirmation-required') {
              current.memoryCapture = receipt;
              render();
            } else message('暂时没有读回记忆回执，请稍后查看。');
          } catch {
            if (state.conversation === conversation) message('未确认保存，请稍后重试。');
          } finally {
            confirm.disabled = false;
          }
        });
        card.append(confirm);
      }
      response.append(card);
    }
  }
  const scope = state.workspace?.usageScope;
  if (scope && m.runId && state.conversation) {
    const messagePath =
      '/api/conversations/' +
      encodeURIComponent(state.conversation) +
      '/messages/' +
      encodeURIComponent(m.id);
    if (m.clarification) {
      const { questionId, questionHash, responseId } = m.clarification;
      const selection = state.selection;
      response.append(
        clarificationPanel(
          m.clarification,
          (text) => {
            if (selection !== state.selection) throw Error('GUI_ORIGINAL_RUN_CHANGED');
            return workspaceFetch(messagePath + '/clarification', {
              method: 'POST',
              headers: { 'x-owner-timeline-workspace': scope, 'content-type': 'application/json' },
              body: JSON.stringify({
                expectedRunId: m.runId,
                questionId,
                questionHash,
                responseId,
                text
              }),
              signal: AbortSignal.timeout(15000),
              cache: 'no-store',
              redirect: 'error'
            });
          },
          async () => {
            if (selection === state.selection) await refresh();
          }
        )
      );
    }
    if (m.output?.feedbackTarget)
      response.append(
        answerFeedback(m.output.feedbackTarget, (change) =>
          workspaceFetch(messagePath + '/feedback', {
            method: change ? 'POST' : 'GET',
            headers: {
              'x-owner-timeline-workspace': scope,
              ...(change ? { 'content-type': 'application/json' } : {})
            },
            ...(change ? { body: JSON.stringify(change) } : {}),
            signal: AbortSignal.timeout(12000),
            cache: 'no-store',
            redirect: 'error'
          })
        )
      );
    const path = messagePath + '/usage';
    response.append(
      requestUsage(() =>
        workspaceFetch(path, {
          headers: { 'x-owner-timeline-workspace': scope },
          signal: AbortSignal.timeout(12000),
          cache: 'no-store',
          redirect: 'error'
        })
      )
    );
  }
  const actions = make('div', undefined, 'turn-actions');
  if (m.output?.report) {
    const report = m.output.report;
    const copy = make('button', '复制 Markdown', 'secondary');
    copy.type = 'button';
    copy.addEventListener('click', async () => {
      try {
        await window.navigator.clipboard.writeText(report.text);
        message('已复制保存的 Markdown 报告。');
      } catch {
        message('无法访问剪贴板，请使用下载 Markdown。');
      }
    });
    const download = make('a', '下载 Markdown', 'secondary download');
    download.href =
      '/api/conversations/' +
      encodeURIComponent(state.conversation!) +
      '/messages/' +
      encodeURIComponent(m.id) +
      '/report.md' +
      (timelineOriginalScope ? '?timelineOriginal=' + timelineOriginalScope : '');
    download.download = 'etf-report-' + m.id + '.md';
    actions.append(copy, download);
  }
  if (
    !m.working &&
    m.status === 'completed' &&
    imageBlocks.some((block) => block.textContent.trim())
  ) {
    const save = make('button', '导出图片', 'secondary');
    save.type = 'button';
    save.addEventListener('click', async () => {
      if (save.disabled) return;
      save.disabled = true;
      try {
        await downloadAnswerImage(document, imageBlocks, m.id, finishCharts());
        message('已导出回答图片。');
      } catch (error) {
        message(
          error instanceof Error && error.message === 'ANSWER_IMAGE_TOO_LONG'
            ? '回答太长，无法导出为单张图片。可下载 Markdown。'
            : '未能生成图片，请重试。'
        );
      } finally {
        save.disabled = false;
      }
    });
    actions.append(save);
  }
  if (scope && m.answerReference && m.output?.answer) {
    const cite = make('button', '引用这条回答', 'secondary');
    const ref = m.answerReference;
    const preview = m.output.answer;
    cite.type = 'button';
    cite.title = '将这条回答作为下一条消息的唯一历史参考，不会自动发送。';
    cite.addEventListener('click', () => {
      if (
        state.submitting ||
        state.pending ||
        !cite.isConnected ||
        state.workspace?.usageScope !== scope ||
        ref.conversationId !== state.conversation
      )
        return;
      chooseAnswer(ref, preview);
      byId('question').focus();
    });
    actions.append(cite);
  }
  const question = m.question,
    sourceId = m.sourceId;
  if (question) {
    const reuse = make('button', '复用这个问题', 'secondary');
    reuse.type = 'button';
    reuse.dataset.reuseQuestion = '';
    reuse.title = '仅在输入框为空时填入，可编辑，不会提交';
    reuse.addEventListener('click', () => {
      if (state.pending || state.submitting || byId('question').value.trim()) return;
      byId('question').value = question;
      if (sourceId && activeWorkspace().sources.some((s) => s.id === sourceId))
        byId('source').value = sourceId;
      saveDraft();
      controls();
      byId('question').focus();
    });
    actions.append(reuse);
  }
  if (actions.childElementCount) response.append(actions);
  const recoveryLabel =
    m.recoveryAction &&
    {
      resume: '继续原任务',
      'settle-expiry': '结算已到期的任务',
      'reconcile-receipt': '核对已交付的结果并继续'
    }[m.recoveryAction];
  if (recoveryLabel && m.runId) {
    const conversationId = state.conversation!;
    const selection = state.selection;
    const current = () => state.conversation === conversationId && state.selection === selection;
    const b = make('button', recoveryLabel, 'secondary');
    b.type = 'button';
    b.addEventListener('click', async () => {
      if (!current() || b.disabled) return;
      try {
        if (liveMode() && !ownerMode() && !confirmLive(Boolean(m.attachment), m.frozenMaterials))
          return;
        b.disabled = true;
        await api('/api/conversations/' + conversationId + '/messages/' + m.id + '/work', {
          expectedRunId: m.runId,
          ...(liveMode() && !ownerMode() ? { approveLive: true } : {})
        });
        if (current()) {
          if (
            activeWorkspace().turnPagination === true &&
            !state.detail?.messages.slice(-50).some((item) => item.id === m.id)
          ) {
            await select(conversationId, m.id);
            return;
          }
          await refresh();
        }
      } catch (e) {
        if (!current()) return;
        if (e instanceof Error && e.message === 'GUI_ORIGINAL_RUN_CHANGED') {
          message('工作区已更改，请刷新页面后重新打开原任务。');
          return;
        }
        message('未能确认继续执行，请核对原任务状态。');
        try {
          await refresh();
        } catch {
          scheduleRefresh();
        }
      }
    });
    response.append(b);
  }
  article.append(prompt, response);
  if (settleCharts) finishCharts();
  return article;
}
function render() {
  const t = byId('transcript'),
    pane = byId('reading-pane');
  const savedTop = pane.scrollTop;
  const atEnd = t.childElementCount > 0 && pane.scrollHeight - pane.clientHeight - savedTop <= 96;
  t.replaceChildren();
  chartQueue = [];
  for (const item of state.detail?.messages ?? []) t.append(renderTurn(item));
  byId('intro').hidden = Boolean(
    state.loading || state.loadFailed || (state.detail?.messages.length ?? 0) > 0
  );
  pane.scrollTop = atEnd ? pane.scrollHeight : savedTop;
  syncTurnHistory();
  controls();
}
function syncTurnHistory() {
  const { anchor, before, opened, loading, retry } = turnHistory;
  const bar = byId('turn-history'),
    button = byId('turn-history-load'),
    status = byId('turn-history-status');
  bar.hidden = !before && !opened;
  byId('turn-history-latest').hidden = state.workspace?.turnPagination !== true || !anchor;
  button.hidden = !before;
  button.disabled = loading;
  button.textContent = retry ? '重试加载更早的对话' : '加载更早的对话';
  status.textContent = loading
    ? '正在加载更早的对话…'
    : retry
      ? '暂时无法加载，当前对话仍可阅读。'
      : opened && !before
        ? '已到这段对话的开头。'
        : '';
}
async function loadOlderTurns() {
  const history = turnHistory,
    selection = state.selection,
    conversation = state.conversation;
  if (
    !conversation ||
    !history.before ||
    history.loading ||
    state.loading ||
    scheduleMode() ||
    byId('main').dataset.ownerMemory === 'true'
  )
    return;
  const current = () => turnHistory === history && state.selection === selection;
  const cursor = history.before;
  history.loading = true;
  history.retry = false;
  history.opened = true;
  syncTurnHistory();
  try {
    const page = await api<Conversation>(
      '/api/conversations/' +
        encodeURIComponent(conversation) +
        '?turns=50&before=' +
        encodeURIComponent(cursor),
      undefined,
      15000
    );
    if (!current()) return;
    if (
      page.id !== conversation ||
      !Array.isArray(page.messages) ||
      page.older === cursor ||
      (page.older !== null && page.messages[0]?.id !== page.older)
    )
      throw Error('INVALID_TURN_PAGE');
    const transcript = byId('transcript'),
      pane = byId('reading-pane'),
      anchor = transcript.children[0];
    const currentMessages = state.detail!.messages,
      known = new Set(currentMessages.map((item) => item.id));
    const older = page.messages.filter((item) => !known.has(item.id));
    const nodes = older.map((item) => renderTurn(item, true));
    const top = anchor?.getBoundingClientRect().top;
    transcript.prepend(...nodes);
    state.detail = { ...state.detail!, messages: [...older, ...currentMessages] };
    history.before = page.older;
    history.loading = false;
    syncTurnHistory();
    if (anchor && top !== undefined) pane.scrollTop += anchor.getBoundingClientRect().top - top;
    controls();
  } catch {
    if (current()) history.retry = true;
  } finally {
    history.loading = false;
    if (current()) syncTurnHistory();
  }
}
function scheduleRefresh() {
  clearTimeout(state.poll);
  if (!state.detail?.messages.some((m) => m.working)) return;
  state.poll = setTimeout(
    () =>
      refresh().catch((error) => {
        if (++state.failures < 3) scheduleRefresh();
        else failed(error);
      }),
    500
  );
}
async function refresh() {
  const selected = state.conversation,
    selection = state.selection;
  if (!selected) return;
  const seq = ++state.refreshSequence;
  const stale = () => state.selection !== selection || seq < state.appliedRefresh;
  let detail;
  const paged = activeWorkspace().turnPagination === true;
  const pageQuery = paged
    ? '?turns=50' + (turnHistory.anchor ? '&through=' + encodeURIComponent(turnHistory.anchor) : '')
    : '';
  try {
    detail = await api<Conversation>(
      '/api/conversations/' + selected + pageQuery,
      undefined,
      15000
    );
  } catch (error) {
    if (!stale()) throw error;
    return;
  }
  if (stale()) return;
  state.appliedRefresh = seq;
  // Whichever read wins for this selection also settles its loading UI.
  const resolving = Boolean(state.loading || state.loadFailed);
  state.loading = null;
  state.loadFailed = false;
  for (const [key, request] of state.stopping) {
    if (
      request.conversationId === selected &&
      !detail.messages.some((m) => m.working && canActOnRun(m) && stopKey(selected, m) === key)
    )
      state.stopping.delete(key);
  }
  state.failures = 0;
  const old = JSON.stringify(state.detail);
  if (paged) {
    if (turnHistory.before === undefined) turnHistory.before = detail.older;
    const newestIds = new Set(detail.messages.map((item) => item.id));
    const older = (state.detail?.messages ?? []).filter((item) => !newestIds.has(item.id));
    detail.messages = [...older, ...detail.messages];
  }
  state.detail = detail;
  const row = activeWorkspace().conversations.find((c) => c.id === selected);
  const title = detail.title;
  if (row && row.title !== title) {
    row.title = title;
    refreshHistory();
    controls();
  }
  if (resolving || old !== JSON.stringify(detail)) render();
  else {
    controls();
    for (const item of detail.messages) {
      const entry = state.progress.get(item.id);
      if (entry?.open) void loadProgress(selected, entry, item);
    }
  }
  scheduleRefresh();
}
function conversationHash(hash = location.hash) {
  const parsed = /^#([A-Za-z0-9_-]{1,48})(?:~([A-Za-z0-9_-]{1,48}))?$/.exec(hash);
  return parsed ? { conversationId: parsed[1], messageId: parsed[2] } : {};
}
function focusTurn(messageId: string) {
  if (messageId)
    Array.from(byId('transcript').children)
      .find((el) => (el as HTMLElement).dataset.turnId === messageId)
      ?.scrollIntoView({ block: 'start' });
}
async function select(id: string, messageId?: string) {
  if (scheduleSaving) return false;
  leaveSchedule();
  if (state.pending && state.pending.conversationId !== id) return;
  memoryView.hide();
  const changed = state.conversation !== id;
  const differentAnchor = messageId !== turnHistory.anchor;
  if (changed) {
    state.progress.clear();
    state.readSources.clear();
    message();
    if (state.conversation) byId('pdf-file').value = '';
    byId('pdf-file').dispatchEvent(new Event('change'));
    byId('research-depth').value = 'auto';
    byId('reasoning-effort').value = '';
    byId('chart-skill').value = '';
    updateChartSkillLabel();
    updateSettingsLabel();
    closeComposerOptions();
    resetEvidence();
    byId('reading-pane').scrollTop = 0;
    state.detail = null;
  }
  clearTimeout(state.poll);
  const selection = ++state.selection;
  state.conversation = id;
  if (changed || differentAnchor) {
    turnHistory = freshTurnHistory(messageId);
    state.detail = null;
  }
  state.loading = state.sendAcknowledged ? 'sent' : 'open';
  state.loadFailed = false;
  restoreDraft();
  location.hash = id + (messageId ? '~' + messageId : '');
  refreshHistory();
  if (compactHistory()) setHistoryOpen(false);
  render();
  try {
    await refresh();
    if (state.selection !== selection) return false;
    if (messageId) focusTurn(messageId);
    else if (activeWorkspace().turnPagination === true && (changed || differentAnchor)) {
      const pane = byId('reading-pane');
      pane.scrollTop = pane.scrollHeight;
    }
    return true;
  } catch {
    if (state.selection !== selection) return false;
    state.loading = null;
    state.loadFailed = true;
    render();
    return false;
  }
}
async function load() {
  const workspace = await api<Workspace>('/api/workspace');
  if (workspace.projectId !== state.workspace?.projectId) state.readSources.clear();
  state.workspace = workspace;
  byId('saved-research-link').hidden = !workspace.capabilities.includes('owner-saved-research');
  const portfolioScope = workspace.usageScope;
  if (
    portfolioScope &&
    workspace.capabilities.includes('owner-household') &&
    !document.getElementById('household-link')
  ) {
    const button = make('button', '家庭账本', 'secondary');
    button.id = 'household-link';
    button.onclick = () => householdPanel(portfolioScope);
    byId('owner-timeline-link').after(button);
  }
  if (portfolioScope && !document.getElementById('portfolio-link')) {
    const button = make('button', '自选与复盘', 'secondary');
    button.id = 'portfolio-link';
    button.onclick = () => portfolioPanel(portfolioScope);
    byId('owner-timeline-link').after(button);
  }
  byId('owner-timeline-link').hidden = !workspace.capabilities.includes('owner-timeline');
  byId('pdf-picker').hidden = !workspace.capabilities.includes('pdf-attachment');
  byId('material-preflight').hidden = !materialsAvailable();
  configureEffortPicker();
  updateSettingsLabel();
  if (ownerMode()) {
    const badge = byId('mode-badge');
    badge.textContent = '真实模型';
    badge.title = '提交后会向已配置的模型发送问题';
    byId('mode-heading').textContent = '今天想了解什么？';
    byId('mode-intro').textContent = '直接输入问题。回复保存在会话历史里。';
    const c = workspace.liveNotice!.connectivity ?? {};
    const paidLabels: Record<string, string> = {
      'deepseek-search': 'DeepSeek',
      'yuanbao-search': '腾讯元宝',
      'yuanbao-mcp': '腾讯元宝 MCP'
    };
    const alternates = (c.searchAlternates ?? []).map((id) => paidLabels[id]).filter(Boolean);
    const capabilities = [
      c.search
        ? paidLabels[c.searchProvider ?? '']
          ? '公开网页搜索（' + paidLabels[c.searchProvider ?? ''] + '，可能计费）'
          : '公开网页搜索（Exa 预览）'
        : null,
      alternates.length ? '补充搜索：' + alternates.join('、') + '（可能计费）' : null,
      c.web ? '公开网页读取' : null,
      c.wind ? 'Wind 基金日收盘价' : null
    ].filter(Boolean);
    byId('mode-note').textContent =
      (capabilities.length
        ? '已启用：' + capabilities.join('、') + '。当前事实以实际来源为准。'
        : '不联网检索新闻或行情。') +
      ' 普通问题可能连同本会话近期问答的摘录发给配置的模型；跨越 PDF 附件轮次不沿用历史。新建会话可从空白开始。';
    byId('source-picker').hidden = true;
    byId('research-depth-picker').hidden = !workspace.capabilities.includes('deep-research');
    updateSettingsLabel();
    configureToolCatalog();
    byId('source').required = false;
    byId('question').placeholder = '输入你的问题';
  } else if (workspace.liveNotice?.publicSofrDate) {
    const date = workspace.liveNotice.publicSofrDate;
    byId('mode-badge').textContent = '真实模型 · SOFR 单日';
    byId('mode-intro').textContent = '只支持纽约联储 ' + date + ' 的公开 SOFR。';
    byId('mode-note').textContent = '不读取其他来源、历史会话或附件。每题单独确认，可能计费。';
    byId('source-picker').hidden = true;
    byId('source').required = false;
    byId('question').placeholder = '纽约联储 ' + date + ' 的 SOFR 是多少？';
  } else if (liveMode()) {
    const badge = byId('mode-badge');
    badge.textContent = '真实模型 · 仅本机';
    badge.title = '显式提交后会向已配置的提供方发送数据并可能计费';
    byId('mode-intro').textContent = byId('pdf-picker').hidden
      ? '选择一份合成资料，明确同意后用所配置的模型生成可回读报告。'
      : '选择演练资料或添加一份文字 PDF。附上 PDF 后，本轮仅使用附件。';
    byId('mode-note').textContent = '真实模型，可能计费。每次提交前须同意发送本次问题与所选资料。';
  }
  const s = byId('source'),
    old = s.value;
  s.replaceChildren();
  for (const source of workspace.sources) {
    const o = make('option', source.title);
    o.value = source.id;
    s.append(o);
  }
  if (workspace.sources.some((x) => x.id === old)) s.value = old;
  byId('daily-watch').hidden = true;
  refreshHistory();
  controls();
}
async function create(initialDraft?: Draft) {
  const c = await api<{ id: string }>('/api/conversations', {});
  await load();
  if (initialDraft) {
    saveDraft(initialDraft, c.id);
    saveDraft({ question: '', sourceId: activeWorkspace().sources[0]?.id ?? '' }, null);
  }
  if (!(await select(c.id))) throw Error('GUI_CONVERSATION_READ_FAILED');
  return c.id;
}
function failed(e: unknown) {
  message(
    (
      {
        CONVERSATION_ANSWER_UNAVAILABLE: '未提交，原回答已变化或不可用。请重新选择一条回答。',
        INVALID_ANSWER_REFERENCE: '引用无效，请重新选择一条回答。',
        GUI_WORKER_BUSY: '已有任务执行，待完成后再提交。',
        MATERIAL_SELECTION_UNRESOLVED: '冻结资料已失效，没有提交研究。',
        MATERIAL_SELECTION_NOT_FOUND: '本项目找不到该份冻结资料。',
        MATERIAL_SELECTION_ORIGINAL_UNAVAILABLE:
          '无法核对原提交的资料，请从会话历史核对，未再次发送。',
        GUI_RESEARCH_SKILL_UNAVAILABLE: '此 Skill 当前不可用。',
        GUI_ORIGIN_REQUIRED: '请从启动命令显示的本机地址打开。',
        OWNER_TIMELINE_WORKSPACE_CHANGED: '工作台已切换，未打开原会话。',
        CONVERSATION_ID_CONFLICT: '原提交内容已不同，请先确认原会话状态。',
        PDF_UPLOAD_LIMIT: 'PDF 不能超过 1 MiB 或 16 页。',
        PDF_LIMIT_PAGES: 'PDF 不能超过 16 页。',
        PDF_LIMIT_TEXT: 'PDF 提取内容超出支持范围，请缩小文件范围。',
        PDF_ENCRYPTED: '该 PDF 已加密，请上传未加密副本。',
        PDF_NO_TEXT_LAYER: '没有可用的文字层。请先用本地 OCR 或上传带文字层的版本。',
        PDF_INVALID_FORMAT: '未识别为 PDF 文件。',
        PDF_PARSE_FAILED: '无法读取这个 PDF。',
        PDF_TIMEOUT: 'PDF 解析超时，请尝试较小的文件。',
        PROJECT_SOURCE_INVALID_INPUT: '请选择文件名有效的 PDF。',
        GUI_PDF_UPLOAD_BUSY: '另一个 PDF 正在处理，请稍后重试。'
      } as Record<string, string>
    )[e instanceof Error ? e.message : ''] ?? '未确认操作结果，请刷新并查看会话；重试会沿用原提交。'
  );
}
const scheduleRoot = byId('schedule-management-page'),
  scheduleNav = byId('schedule-management-link');
const draftView = byId('schedule-draft'),
  dailyForm = byId('daily-form'),
  digestView = byId('daily-digest-settings');
const scheduleStatus = byId('schedule-status'),
  scheduleCancel = byId('schedule-cancel');
let scheduleEditor: ScheduleEditor | null = null,
  scheduleSaving = false,
  scheduleScrollTop = 0,
  scheduleRead = 0,
  scheduleReadFlight: Promise<ScheduleResult | null> | null = null;
let dailyRequestId: string | null = null,
  dailyEmailToken: string | null = null,
  dailyDigestToken: string | null = null;
const dailyStatuses: Record<string, string> = {
  unknown: '结果未知，不会自动重跑',
  submitted: '已提交',
  completed: '已完成',
  failed: '未完成',
  cancelled: '已取消'
};
const emailStatuses: Record<string, string> = {
  pending: '邮件待处理',
  accepted: '邮件服务已接收',
  'not-dispatched': '邮件未发出',
  unknown: '邮件结果未知，不会自动重发',
  unavailable: '无可发送的正文',
  empty: '没有纳入摘要的追踪'
};
const canEditDaily = () =>
  ownerMode() && state.workspace?.capabilities?.includes('daily-watch') === true;
const canManageSchedules = () =>
  ownerMode() && (canEditDaily() || state.workspace?.capabilities?.includes('schedule-management'));
const scheduleManagement = mountScheduleManagementPage({
  root: byId('schedule-management-pane'),
  mayCreate: canEditDaily,
  async read() {
    const revision = ++scheduleRead;
    const current = () => revision === scheduleRead && scheduleMode() === 'manage';
    const start = async () =>
      current()
        ? readScheduleManagement({
            readMain: () =>
              api<ScheduleResult['data']>('/api/schedule-management', undefined, 8000),
            readDetails: canEditDaily()
              ? () => api<DailyWatch>('/api/daily-watch', undefined, 8000)
              : null,
            isCurrent: current
          })
        : null;
    // Reopening while an old read settles must not take the same database slot.
    // Existing per-request timeouts bound this wait; stale queued reads never start.
    const flight = scheduleReadFlight ? scheduleReadFlight.then(start, start) : start();
    scheduleReadFlight = flight;
    try {
      const view = await flight;
      if (!view || !current()) return null;
      byId('schedule-digest-link').hidden = !view.digestAvailable;
      return view.data;
    } finally {
      if (scheduleReadFlight === flight) scheduleReadFlight = null;
    }
  },
  openEditor(action) {
    void openScheduleEditor(action);
  },
  back() {
    leaveSchedule();
    byId('history-toggle').focus();
  }
});
function scheduleMode() {
  return byId('main').dataset.scheduleView;
}
function enterSchedule(mode: 'manage' | 'editor') {
  memoryView.hide();
  if (!scheduleMode()) scheduleScrollTop = byId('reading-pane').scrollTop;
  byId('main').dataset.scheduleView = mode;
  scheduleRoot.hidden = false;
  byId('schedule-management-pane').hidden = mode !== 'manage';
  draftView.hidden = mode !== 'editor';
  byId('schedule-digest-link').hidden = true;
  scheduleNav.setAttribute('aria-current', 'page');
  setEvidenceOpen(false);
  if (compactHistory()) setHistoryOpen(false);
  byId('reading-pane').scrollTop = 0;
}
function clearScheduleEditor() {
  scheduleEditor = null;
  dailyRequestId = null;
  byId('daily-question').readOnly = false;
  dailyEmailToken = null;
  dailyDigestToken = null;
  byId('daily-watch').append(dailyForm, digestView);
  dailyForm.reset();
  byId('daily-digest-form').reset();
  byId('schedule-history-slot').replaceChildren();
}
function leaveSchedule() {
  if (!scheduleMode() || scheduleSaving) return;
  scheduleManagement.close();
  scheduleRead++;
  clearScheduleEditor();
  scheduleRoot.hidden = true;
  draftView.hidden = true;
  byId('schedule-action-notice').hidden = true;
  delete byId('main').dataset.scheduleView;
  scheduleNav.removeAttribute('aria-current');
  byId('reading-pane').scrollTop = scheduleScrollTop;
}
function openScheduleManagement() {
  if (!canManageSchedules() || scheduleSaving) return;
  clearScheduleEditor();
  enterSchedule('manage');
  scheduleManagement.focus();
  void scheduleManagement.refresh();
}
function closeScheduleEditor() {
  if (!scheduleEditor || scheduleSaving) return;
  if (scheduleEditor.homeRef) leaveSchedule();
  else openScheduleManagement();
}

scheduleNav.addEventListener('click', openScheduleManagement);
scheduleCancel.addEventListener('click', closeScheduleEditor);
byId('schedule-digest-link').addEventListener(
  'click',
  () => void openScheduleEditor({ mode: 'edit', item: { kind: 'daily-digest' } })
);
function syncScheduleManagement() {
  scheduleNav.hidden = !canManageSchedules();
  scheduleNav.disabled = Boolean(state.submitting || scheduleSaving);
  if (scheduleNav.hidden) leaveSchedule();
}
function showScheduleHistory(rows?: ScheduleHistory[]) {
  if (!rows?.length) return;
  const section = byId('schedule-history-slot'),
    list = make('ul');
  section.append(make('h3', '执行记录'), list);
  for (const row of rows) {
    const entry = make(
      'li',
      row.date +
        ' · ' +
        (dailyStatuses[row.status] ?? '状态待核对') +
        (emailStatuses[row.emailStatus] ? ' · ' + emailStatuses[row.emailStatus] : '')
    );
    for (const [record, label] of [
      [row, '查看本轮对话'],
      [row.baseline, row.baseline?.date ? '基线：' + row.baseline.date : '']
    ] as const) {
      if (!record?.conversationId || !record.messageId) continue;
      const button = make('button', label, 'secondary');
      button.type = 'button';
      button.addEventListener('click', () => {
        if (!scheduleSaving) void select(record.conversationId!, record.messageId);
      });
      entry.append(button);
    }
    list.append(entry);
  }
}
async function openScheduleEditor({
  mode,
  item,
  homeAction
}: {
  homeAction?: { prompt: string; ref: RecommendationRef };
  mode: 'create' | 'edit';
  item?: { kind: string; id?: string };
}) {
  if (!canEditDaily() || scheduleEditor || scheduleSaving) return;
  const kind = item?.kind ?? 'daily-watch';
  if (kind !== 'daily-watch' && kind !== 'daily-digest') return;
  byId('schedule-action-notice').hidden = true;
  const editor: ScheduleEditor = {
    kind,
    id: mode === 'edit' ? item?.id : null,
    homeRef: homeAction?.ref
  };
  scheduleEditor = editor;
  scheduleManagement.close();
  scheduleRead++;
  const isDigest = editor.kind === 'daily-digest',
    save = byId(isDigest ? 'daily-digest-save' : 'daily-save');
  dailyForm.reset();
  byId('daily-digest-form').reset();
  byId('schedule-title').textContent = isDigest
    ? '设置每日邮件摘要'
    : editor.id
      ? '编辑定时任务'
      : '新建定时任务';
  byId('schedule-note').textContent = isDigest
    ? '设置发送摘要的北京时间。邮件摘要不会启动研究。'
    : '核对追踪问题与北京时间。只有保存后才会创建或更新任务。';
  byId('daily-question').value = homeAction?.prompt ?? '';
  byId('daily-question').readOnly = !!homeAction;
  byId('daily-enabled').checked = true;
  byId('daily-email-choice').hidden = true;
  byId('daily-digest-watch-choice').hidden = true;
  const slot = byId('schedule-form-slot'),
    form = isDigest ? digestView : dailyForm;
  slot.replaceChildren(form);
  form.hidden = false;
  save.disabled = true;
  enterSchedule('editor');
  scheduleStatus.textContent = '正在读取任务设置…';
  byId('schedule-title').focus();
  try {
    const [data, requestId] = await Promise.all([
      api<DailyWatch>('/api/daily-watch', undefined, 8000),
      homeAction ? homeActionId(activeWorkspace().projectId, homeAction.ref) : null
    ]);
    if (scheduleEditor === editor && requestId) dailyRequestId = requestId;
    if (scheduleEditor !== editor) return;
    dailyEmailToken = data.emailConsentToken ?? null;
    dailyDigestToken = data.digest?.consentToken ?? null;
    if (isDigest) {
      if (!data.digest?.available) throw Error('DIGEST_UNAVAILABLE');
      byId('daily-digest-time').value = data.digest.localTime ?? '';
      byId('daily-digest-on').checked = data.digest.enabled && !data.digest.requiresConfirmation;
      byId('daily-digest-status').textContent = '';
      byId('daily-digest-note').textContent =
        '收件人：' + (data.digest.recipientPreview ?? '已配置收件人') + '。';
      byId('daily-digest-history').replaceChildren(
        ...(data.digest.history ?? []).map((row) =>
          make('li', row.date + ' · ' + (emailStatuses[row.status] ?? '状态待核对'))
        )
      );
    } else {
      byId('daily-email-choice').hidden = !data.emailAvailable;
      byId('daily-email-target').textContent =
        (data.emailContentMode === 'full-report' ? '（包含完整正文）' : '') +
        (data.emailPreview ? '（' + data.emailPreview + '）' : '');
      byId('daily-digest-watch-choice').hidden = !data.digest?.available;
      if (editor.id) {
        const watch = data.items.find((row) => row.id === editor.id);
        if (!watch) throw Error('WATCH_MISSING');
        byId('daily-question').value = watch.question;
        byId('daily-time').value = watch.localTime;
        byId('daily-enabled').checked = watch.enabled;
        byId('daily-email').checked = watch.emailConfirmed;
        byId('daily-digest-watch').checked = watch.digestConfirmed;
        showScheduleHistory(watch.history);
      }
    }
    scheduleStatus.textContent =
      !isDigest && data.autorun === false ? '定时服务尚未开启，可先保存。' : '';
    save.disabled = false;
    byId(isDigest ? 'daily-digest-time' : 'daily-question').focus();
  } catch {
    if (scheduleEditor === editor)
      scheduleStatus.textContent = '暂时读不到任务设置，未保存任何改动。请返回后重试。';
  }
}
function saveSchedule(
  form: HTMLFormElement,
  saveId: 'daily-save' | 'daily-digest-save',
  kind: ScheduleEditor['kind'],
  write: (editor: ScheduleEditor) => Promise<void>
) {
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const editor = scheduleEditor,
      save = byId(saveId);
    if (!editor || editor.kind !== kind || save.disabled || scheduleSaving) return;
    scheduleSaving = true;
    save.disabled = true;
    scheduleCancel.disabled = true;
    syncScheduleManagement();
    try {
      await write(editor);
      scheduleSaving = false;
      closeScheduleEditor();
      if (editor.homeRef) {
        message('定时任务已保存。');
        return;
      }
      const notice = byId('schedule-action-notice');
      notice.textContent = '定时任务已保存。';
      notice.hidden = false;
    } catch (error) {
      scheduleStatus.textContent =
        error instanceof Error && error.message === 'HOME_SCHEDULE_RECOMMENDATION_STALE'
          ? '推荐已过期或已有任务发生变更，未创建重复任务。请先核对定时任务。'
          : '未确认保存，请先刷新状态。';
    } finally {
      scheduleSaving = false;
      scheduleCancel.disabled = false;
      save.disabled = false;
      syncScheduleManagement();
    }
  });
}
saveSchedule(dailyForm, 'daily-save', 'daily-watch', async (editor) => {
  if (!editor.id) dailyRequestId ??= 'w' + crypto.randomUUID().replaceAll('-', '').slice(0, 24);
  const expected = editor.id ?? dailyRequestId;
  const receipt = await api<{ id: string }>(
    '/api/daily-watch' + (editor.id ? '/' + encodeURIComponent(editor.id) : ''),
    {
      ...(editor.id ? {} : { requestId: expected }),
      ...(editor.homeRef ? { homeRecommendation: editor.homeRef } : {}),

      question: byId('daily-question').value,
      localTime: byId('daily-time').value,
      enabled: byId('daily-enabled').checked,
      ...(!byId('daily-digest-watch-choice').hidden
        ? {
            digestEnabled: byId('daily-digest-watch').checked,
            ...(byId('daily-digest-watch').checked ? { digestConsentToken: dailyDigestToken } : {})
          }
        : {}),
      ...(!byId('daily-email-choice').hidden
        ? {
            emailEnabled: byId('daily-email').checked,
            ...(byId('daily-email').checked ? { emailConsentToken: dailyEmailToken } : {})
          }
        : {})
    },
    15000
  );
  if (receipt?.id !== expected) throw Error('UNKNOWN_DAILY_RECEIPT');
  if (editor.homeRef)
    void home?.accepted(editor.homeRef, { kind: 'schedule', watchId: receipt.id });
});
saveSchedule(byId('daily-digest-form'), 'daily-digest-save', 'daily-digest', async () => {
  const enabled = byId('daily-digest-on').checked;
  await api(
    '/api/daily-digest',
    {
      localTime: byId('daily-digest-time').value,
      enabled,
      ...(enabled ? { consentToken: dailyDigestToken } : {})
    },
    15000
  );
});

byId('history-toggle').addEventListener('click', () =>
  preserveReadingAnchor(() => setHistoryOpen(!panelExpanded('history-toggle')))
);
for (const id of ['history-toggle', 'history'])
  byId(id).addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !panelExpanded('history-toggle')) return;
    event.preventDefault();
    preserveReadingAnchor(() => setHistoryOpen(false));
    byId('history-toggle').focus();
  });
byId('evidence-toggle').addEventListener('click', () => {
  workbench.lastCitation = null;
  preserveReadingAnchor(() => setEvidenceOpen(!panelExpanded('evidence-toggle')));
});
byId('desktop-evidence').addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  event.preventDefault();
  preserveReadingAnchor(() => setEvidenceOpen(false));
  byId('evidence-toggle').focus();
});
byId('turn-history-load').addEventListener('click', () => void loadOlderTurns());
byId('turn-history-latest').addEventListener('click', () => {
  if (state.conversation) void select(state.conversation).catch(failed);
});
byId('reading-pane').addEventListener(
  'scroll',
  () => {
    if (!turnHistory.retry && byId('reading-pane').scrollTop <= 96) void loadOlderTurns();
  },
  { passive: true }
);
byId('history-search').addEventListener('input', () => {
  if (state.workspace) {
    refreshHistory();
    controls();
  }
});
byId('question').addEventListener('input', () => {
  homeChat = undefined;
  if (!state.pending) {
    saveDraft();
    controls();
  }
});
byId('pdf-file').addEventListener('change', () => {
  syncHome();
  const file = byId('pdf-file').files?.[0];
  const toggle = byId('pdf-toggle');
  toggle.textContent = file ? '已附 PDF' : '＋ PDF';
  controls();
  toggle.dataset.active = String(Boolean(file));
  if (file) toggle.title = file.name;
  else toggle.removeAttribute('title');
});
function updateChartSkillLabel() {
  syncHome();
  const field = byId('chart-skill'),
    hasSkill = Boolean(field.value);
  const trigger = byId('chart-skill-toggle');
  trigger.textContent = hasSkill
    ? (
        field.selectedOptions?.[0]?.textContent ??
        (field.value === 'financial-chart@1' ? '金融图表' : '已选 Skill')
      ).split('（')[0]
    : '选工具';
  trigger.dataset.active = String(hasSkill);
  byId('chart-skill-clear').hidden = !hasSkill;
}
function updateSettingsLabel() {
  const settings = byId('research-settings');
  settings.hidden = byId('research-depth-picker').hidden && byId('reasoning-effort-picker').hidden;
  const active =
    (!byId('research-depth-picker').hidden && byId('research-depth').value !== 'auto') ||
    (!byId('reasoning-effort-picker').hidden && Boolean(byId('reasoning-effort').value));
  const trigger = byId('research-settings-toggle');
  trigger.title = active ? '设置（已选研究选项）' : '设置';
  trigger.setAttribute('aria-label', trigger.title);
  trigger.dataset.active = String(active);
}
const composerOptions = [
  'chart-skill-picker',
  'pdf-picker',
  'research-settings',
  'mode-disclosure'
] as const;
function closeComposerOptions(except?: HTMLElement) {
  for (const id of composerOptions) {
    const panel = byId(id);
    if (panel !== except) panel.open = false;
  }
}
for (const id of composerOptions) {
  const panel = byId(id);
  panel.addEventListener('toggle', () => {
    if (panel.open) {
      closeComposerOptions(panel);
      fitComposerPanels();
    }
  });
  panel.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !panel.open) return;
    event.preventDefault();
    panel.open = false;
    panel.querySelector('summary')?.focus({ preventScroll: true });
  });
}
byId('chart-skill-clear').addEventListener('click', () => {
  if (state.pending || state.submitting) return;
  byId('chart-skill').value = '';
  updateChartSkillLabel();
  saveDraft();
  byId('chart-skill-picker').open = false;
  byId('chart-skill-toggle').focus({ preventScroll: true });
});
byId('chart-skill').addEventListener('change', () => {
  updateChartSkillLabel();
  if (!state.pending) saveDraft();
  byId('chart-skill-picker').open = false;
  byId('chart-skill-toggle').focus({ preventScroll: true });
});
byId('source').addEventListener('change', () => {
  if (!state.pending) saveDraft();
});
for (const id of ['research-depth', 'reasoning-effort'])
  byId(id).addEventListener('change', () => {
    updateSettingsLabel();
    if (!state.pending) saveDraft();
  });
byId('close-evidence').addEventListener('click', () => byId('mobile-evidence').close());
byId('mobile-evidence').addEventListener('close', () => {
  if (!compactEvidence()) return;
  byId('evidence-toggle').setAttribute('aria-expanded', 'false');
  const trigger = workbench.lastCitation;
  workbench.lastCitation = null;
  (trigger?.isConnected ? trigger : byId('evidence-toggle')).focus({ preventScroll: true });
});
byId('new').addEventListener('click', () => {
  if (state.submitting || state.pending || !state.workspace || scheduleSaving) return;
  leaveSchedule();
  memoryView.hide();
  state.submitting = true;
  controls();
  create()
    .catch(failed)
    .finally(() => {
      state.submitting = false;
      controls();
    });
});
byId('stop').addEventListener('click', stopCurrentRun);
byId('conversation-retry').addEventListener('click', () => {
  if (state.loadFailed && !state.submitting && state.conversation)
    void select(state.conversation, conversationHash().messageId);
});
byId('composer').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (
    state.submitting ||
    state.loading ||
    state.loadFailed ||
    state.detail?.messages.some((m) => m.working)
  )
    return;
  const q = byId('question');
  if (!q.value.trim() && !state.pending) return;
  const portfolioScope = state.workspace?.usageScope;
  if (!state.pending && portfolioScope && privateHoldingIntent(q.value)) {
    state.submitting = true;
    controls();
    message();
    try {
      await localHoldings(q.value, portfolioScope);
      q.value = '';
      saveDraft();
    } catch {
      message('本地持仓不可用，请检查登录和授权。未调用模型。');
    } finally {
      state.submitting = false;
      controls();
    }
    return;
  }
  if (!state.pending && (materialsEditing || (chosenMaterials && !materialsReady))) return;
  const file = !state.pending && !byId('pdf-picker').hidden ? byId('pdf-file').files?.[0] : null;
  if (file && selectedAnswer) {
    message('请取消回答引用或移除 PDF 附件。');
    return;
  }
  if (file && chosenMaterials) {
    message('请移除单个 PDF 附件，或清除已冻结的资料。');
    return;
  }
  if (
    liveMode() &&
    !ownerMode() &&
    !confirmLive(
      Boolean(file || state.pending?.input.attachmentId),
      !!(chosenMaterials || state.pending?.input.materialSelectionId)
    )
  )
    return;
  try {
    message();
    state.submitting = true;
    state.sending = true;
    controls();
    closeComposerOptions();
    const original = formDraft();
    const homeRef = homeChat?.prompt === original.question ? homeChat.ref : undefined;
    homeChat = undefined;
    const chartSkill = !state.pending ? original.chartSkill : undefined;
    if (file && chartSkill) {
      message('请在图表 Skill 和 PDF 附件之间选择一种。');
      return;
    }
    if (!state.conversation) await create(original);
    else if (!state.pending) saveDraft(original);
    let attachment;
    if (file) {
      if (file.size > 1048576) throw new Error('PDF_UPLOAD_LIMIT');
      const response = await workspaceFetch('/api/conversations/' + state.conversation + '/pdf', {
        method: 'POST',
        headers: { 'content-type': 'application/pdf', 'x-pdf-name': encodeURIComponent(file.name) },
        body: file
      });
      if (response.status === 413) throw new Error('PDF_UPLOAD_LIMIT');
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error);
      attachment = payload.id;
    }
    state.pending ??= {
      ...(homeRef ? { homeRef } : {}),
      conversationId: state.conversation!,
      input: {
        messageId: homeRef
          ? await homeActionId(activeWorkspace().projectId, homeRef, state.conversation!)
          : 'm' + Date.now() + '-' + crypto.randomUUID().replaceAll('-', '').slice(0, 24),
        question: original.question,
        ...(ownerMode()
          ? {
              ...(attachment ? { attachmentId: attachment } : chartSkill ? { chartSkill } : {}),
              ...(selectedAnswer ? { answerReference: selectedAnswer } : {}),
              researchDepth: original.researchDepth,
              ...(original.skillId ? { skillId: original.skillId } : {}),
              ...effortField(original.reasoningEffort)
            }
          : original.materialSelectionId
            ? { materialSelectionId: original.materialSelectionId }
            : attachment
              ? { attachmentId: attachment }
              : { sourceId: original.sourceId })
      }
    };
    sessionStorage.setItem(pendingKey(), JSON.stringify(state.pending));
    const { conversationId, input } = state.pending;
    const admitted = await api<{ id: string; runId?: string; status?: string }>(
      '/api/conversations/' + conversationId + '/messages',
      liveMode() && !ownerMode() ? { ...input, approveLive: true } : input,
      25000,
      input.answerReference ? activeWorkspace().usageScope : undefined
    );
    confirmHomeChat(state.pending, admitted);
    state.sending = false;
    state.sendAcknowledged = true;
    clearMatchingDraft(state.pending);
    chooseAnswer();
    state.pending = null;
    sessionStorage.removeItem(pendingKey());
    q.value = '';
    void restoreMaterials();
    byId('pdf-file').value = '';
    byId('pdf-file').dispatchEvent(new Event('change'));
    byId('research-depth').value = 'auto';
    byId('reasoning-effort').value = '';
    byId('chart-skill').value = '';
    updateChartSkillLabel();
    updateSettingsLabel();
    closeComposerOptions();
    // The write was already confirmed. A history refresh failure must not
    // masquerade as a failed send or trigger resubmission.
    const detail = select(conversationId);
    void refreshHistoryOrder().catch(() => {});
    await detail;
  } catch (error) {
    if (
      state.pending?.input.answerReference &&
      error instanceof Error &&
      ['CONVERSATION_ANSWER_UNAVAILABLE', 'INVALID_ANSWER_REFERENCE'].includes(error.message)
    ) {
      state.pending = null;
      sessionStorage.removeItem(pendingKey());
      chooseAnswer();
    }
    if (
      state.pending?.input.materialSelectionId &&
      error instanceof Error &&
      ['MATERIAL_SELECTION_UNRESOLVED', 'MATERIAL_SELECTION_NOT_FOUND'].includes(error.message)
    ) {
      state.pending = null;
      sessionStorage.removeItem(pendingKey());
      materialsReady = false;
      materialStatus('未提交：资料已失效。请清除或重新预览。');
    }
    failed(error);
  } finally {
    state.submitting = false;
    state.sending = false;
    state.sendAcknowledged = false;
    controls();
  }
});
try {
  initWorkbench();
  await load();
  if (timelineOriginalScope) {
    // Never fall back to the first available conversation, or override the
    // exact timeline address with an unrelated pending local draft.
    const { conversationId, messageId } = conversationHash();
    const opened =
      conversationId &&
      messageId &&
      activeWorkspace().conversations.some((c) => c.id === conversationId) &&
      (await select(conversationId, messageId));
    if (!opened && !timelineOriginalRejected) location.replace('/timeline#original-unavailable');
  } else {
    const stored = sessionStorage.getItem(pendingKey());
    const legacy =
      sessionStorage.getItem('local-gui-pending@1') ||
      (ownerMode() && sessionStorage.getItem('local-gui-pending@2:' + activeWorkspace().projectId));
    const pending: PendingTurn | null = stored ? JSON.parse(stored) : null;
    const anchor = conversationHash();
    const wanted = pending?.conversationId ?? anchor.conversationId;
    const existing =
      activeWorkspace().conversations.find((c) => c.id === wanted) ??
      (homeEnabled() && !wanted ? undefined : activeWorkspace().conversations[0]);
    if (existing) {
      if (pending?.conversationId === existing.id) state.pending = pending;
      await select(
        existing.id,
        !pending && anchor.conversationId === existing.id ? anchor.messageId : undefined
      );
      if (pending && state.pending === pending) {
        const admitted = state.detail?.messages.find(
          (m) => m.id === pending.input.messageId && m.status !== 'admission-pending'
        );
        if (admitted) {
          confirmHomeChat(pending, admitted);
          clearMatchingDraft(pending);
          sessionStorage.removeItem(pendingKey());
          state.pending = null;
          restoreDraft();
        } else message('上一笔提交仍待确认。重试将使用原消息编号。');
      }
    } else restoreDraft();
    if (!state.pending && !stored && legacy)
      message('发现旧版未确认提交，未重发。请先核对会话历史。');
  }
  controls();
} catch (error) {
  failed(error);
}

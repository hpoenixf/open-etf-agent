import { LEGACY_CLOSE_TOOL } from '../data/tools.mts';
import { createHash } from 'node:crypto';
export const AUTO_RESEARCH_INTENT = 'auto-intent@1';
export const DEEP_RESEARCH_CONTRACT = 'deep-evidence@1';
export const STANDARD_RESEARCH_CONTRACT = 'standard-research@1';
export const DEEP_EVIDENCE_REVISION = 'evidence-milestones@1';
export const RESEARCH_NEEDS_REVISION = 'research-needs@1';
const DEEP_NEEDS_PROFILE = 'deep-evidence@3';
const AUTO_NEEDS_PROFILE = 'auto-intent@3';
export const ANALYSIS_RESEARCH_REVISION = 'research-analysis@1';
const DEEP_ANALYSIS_PROFILE = 'deep-evidence@4';
const AUTO_ANALYSIS_PROFILE = 'auto-intent@4';
export const usesResearchAnalysis = (profile: unknown) =>
  profile === DEEP_ANALYSIS_PROFILE || profile === AUTO_ANALYSIS_PROFILE;
export const usesResearchNeeds = (profile: unknown) =>
  profile === DEEP_NEEDS_PROFILE || profile === AUTO_NEEDS_PROFILE || usesResearchAnalysis(profile);
export const isDeepResearchNeedsActive = (profile: unknown, messages: ResearchHistory) =>
  profile === DEEP_NEEDS_PROFILE ||
  profile === DEEP_ANALYSIS_PROFILE ||
  ((profile === AUTO_NEEDS_PROFILE || profile === AUTO_ANALYSIS_PROFILE) &&
    readResearchIntent(messages) === 'deep');
const DEEP_EVIDENCE_PROFILE = 'deep-evidence@2';
const AUTO_EVIDENCE_PROFILE = 'auto-intent@2';
export const isAutoResearchProfile = (profile: unknown) =>
  profile === AUTO_RESEARCH_INTENT ||
  profile === AUTO_EVIDENCE_PROFILE ||
  profile === AUTO_NEEDS_PROFILE ||
  profile === AUTO_ANALYSIS_PROFILE;
export const usesDeepEvidenceMilestones = (profile: unknown) =>
  profile === DEEP_EVIDENCE_PROFILE ||
  profile === AUTO_EVIDENCE_PROFILE ||
  usesResearchNeeds(profile);
export const isDeepResearchProfile = (profile: unknown) =>
  profile === DEEP_RESEARCH_CONTRACT ||
  profile === DEEP_EVIDENCE_PROFILE ||
  profile === DEEP_NEEDS_PROFILE ||
  profile === DEEP_ANALYSIS_PROFILE;
export const RESEARCH_INTENT_TOOL = 'select_research_intent';
const MIDRUN = 'auto-midrun-intent@1';

type Fields = Readonly<Record<string, unknown>>;
type SourceLinkInventory = Fields & {
  readonly schemaVersion?: unknown;
  readonly originalSha256?: unknown;
  readonly links?: unknown;
};
type ResearchObservation = Fields & {
  readonly pdf?: { readonly originalSha256?: unknown } | null;
  readonly pdfLinks?: SourceLinkInventory | null;
};
type ResearchCall = Readonly<{
  id: string;
  name: string;
  arguments?: Fields | null;
}>;
export type ResearchHistory = readonly Readonly<{
  role: string;
  calls?: readonly ResearchCall[] | null;
  callId?: unknown;
  result?: Readonly<{
    callId?: unknown;
    status?: unknown;
    dispatched?: unknown;
    value?: ResearchObservation | null;
  }> | null;
}>[];

type ResearchSnapshot = Readonly<{
  messages?: ResearchHistory;
  phase?: unknown;
  status?: unknown;
  rounds?: unknown;
}>;
type PersistedResearchRun = Readonly<{
  snapshot?: ResearchSnapshot;
  definition: Readonly<{
    rootLimits: Readonly<{ model: number }>;
    deadlineAt: number;
    limits: Readonly<{ timeoutMs: number }>;
  }>;
  rootUsage?: Readonly<{ model: number }>;
}>;
type Selection = 'research' | 'deep';
type ResearchIntent = Selection | 'direct';
export type ResearchIntentReceipt =
  | Readonly<{ kind: 'research-intent-unapplied@1' }>
  | Readonly<{ kind: typeof AUTO_RESEARCH_INTENT; intent: Selection }>
  | Readonly<{ kind: typeof MIDRUN; intent: 'deep'; observedAt: number; modelUsed: number }>;
type DeepResearchPhase =
  | 'delivered'
  | 'delivery-unverified'
  | 'stopped'
  | 'originals-read'
  | 'sources-checked'
  | 'collecting'
  | 'awaiting-first-proposal';
export type ResearchEvidenceProgress = Readonly<{
  schemaVersion: typeof DEEP_EVIDENCE_REVISION;
  phase: DeepResearchPhase;
  originalsRead: number;
  settledSourceChecks: number;
  unavailableSourceChecks: number;
}>;

const safeInteger = (value: unknown): value is number => Number.isSafeInteger(value);
const observation = (value: unknown) => value as ResearchObservation | null | undefined;
const fields = (value: unknown) => value as Fields | null | undefined;

export function researchProfileFor(mode: unknown, revision?: unknown) {
  if (revision !== undefined) {
    if (revision === ANALYSIS_RESEARCH_REVISION)
      return mode === 'deep'
        ? DEEP_ANALYSIS_PROFILE
        : mode === 'auto'
          ? AUTO_ANALYSIS_PROFILE
          : undefined;
    if (revision === RESEARCH_NEEDS_REVISION)
      return mode === 'deep'
        ? DEEP_NEEDS_PROFILE
        : mode === 'auto'
          ? AUTO_NEEDS_PROFILE
          : undefined;
    if (revision !== DEEP_EVIDENCE_REVISION) return undefined;
    return mode === 'deep'
      ? DEEP_EVIDENCE_PROFILE
      : mode === 'auto'
        ? AUTO_EVIDENCE_PROFILE
        : undefined;
  }
  return mode === 'deep'
    ? DEEP_RESEARCH_CONTRACT
    : mode === 'auto'
      ? AUTO_RESEARCH_INTENT
      : mode === 'standard'
        ? STANDARD_RESEARCH_CONTRACT
        : undefined;
}
const EVIDENCE_NAMES = new Set<unknown>([
  'read_page',
  'read_pdf_page',
  'public_web_read',
  'query_data',
  LEGACY_CLOSE_TOOL
]);
export const hasResearchEvidence = (
  tools: readonly (string | { readonly name?: unknown } | null | undefined)[]
) => tools.some((tool) => EVIDENCE_NAMES.has(typeof tool === 'string' ? tool : tool?.name));
export const validResearchProfile = (profile: unknown) =>
  isAutoResearchProfile(profile) ||
  isDeepResearchProfile(profile) ||
  profile === STANDARD_RESEARCH_CONTRACT;
const firstCalls = (messages: ResearchHistory) =>
  messages.find((m) => m.role === 'assistant')?.calls;
function selection(value: unknown): value is Selection {
  return value === 'research' || value === 'deep';
}
// Only a matching actual first Host result, not model prose or source text, can promote.
export function readResearchIntent(messages: ResearchHistory): ResearchIntent {
  for (const [i, m] of messages.entries()) {
    if (
      m.role !== 'assistant' ||
      m.calls?.length !== 1 ||
      m.calls[0].name !== RESEARCH_INTENT_TOOL ||
      m.calls[0].arguments?.intent !== 'deep'
    )
      continue;
    const prior = messages[i + 1],
      r = prior?.result;
    if (
      prior?.role === 'tool' &&
      prior.callId === m.calls[0].id &&
      r?.callId === prior.callId &&
      r.status === 'succeeded' &&
      r.dispatched === true &&
      r.value?.kind === MIDRUN &&
      r.value.intent === 'deep'
    )
      return 'deep';
  }
  const calls = firstCalls(messages);
  if (!Array.isArray(calls) || calls.length !== 1 || calls[0].name !== RESEARCH_INTENT_TOOL)
    return 'direct';
  const { id, arguments: args } = calls[0];
  const matches = messages.filter((m) => m.role === 'tool' && m.callId === id);
  const result = matches.length === 1 ? matches[0].result : null;
  const value = result?.value;
  return result?.status === 'succeeded' &&
    result.callId === id &&
    value?.kind === AUTO_RESEARCH_INTENT &&
    selection(value.intent) &&
    value.intent === args?.intent
    ? value.intent
    : 'direct';
}
export function canOfferMidrunIntent(
  profile: unknown,
  state: Readonly<{ messages: ResearchHistory }>,
  nextModel: number,
  modelLimit: number,
  deadlineAt: number,
  timeoutMs: number
): boolean {
  if (
    !isAutoResearchProfile(profile) ||
    nextModel * 5 >= modelLimit * 4 ||
    deadlineAt - Date.now() <= timeoutMs / 5
  )
    return false;
  const messages = state.messages;
  if (
    messages.some(
      (m) =>
        m.role === 'assistant' &&
        m.calls?.some((c) => c.name === RESEARCH_INTENT_TOOL && c.arguments?.intent === 'deep')
    )
  )
    return false;
  return (readDeepResearchProgress(DEEP_ANALYSIS_PROFILE, { messages })?.originalsRead ?? 0) > 0;
}
// The frozen Host chooses an asynchronous native PostgreSQL reader or a
// synchronous source reader. Never inspect a Promise as if it were a persisted Run.
export type ResearchIntentReader<T> = () =>
  T | null | undefined | PromiseLike<T | null | undefined>;

export function researchIntentTool(
  readSnapshot: ResearchIntentReader<ResearchSnapshot>,
  { readRun }: { readRun?: ResearchIntentReader<PersistedResearchRun> } = {}
) {
  async function midrun(
    input: unknown,
    callId: string,
    time: unknown,
    submittedModels?: unknown
  ): Promise<ResearchIntentReceipt | null> {
    const args = fields(input);
    const run = await readRun?.(),
      messages = run?.snapshot?.messages ?? [];
    if (!run || args?.intent !== 'deep' || Object.keys(args).length !== 1 || !safeInteger(time))
      return null;
    const index = messages.findIndex(
      (m) =>
        m.role === 'assistant' &&
        m.calls?.length === 1 &&
        m.calls[0].name === RESEARCH_INTENT_TOOL &&
        m.calls[0].id === callId
    );
    if (
      index < 1 ||
      messages
        .slice(0, index)
        .some(
          (m) =>
            m.role === 'assistant' &&
            m.calls?.some((c) => c.name === RESEARCH_INTENT_TOOL && c.arguments?.intent === 'deep')
        )
    )
      return null;
    const before = messages.slice(0, index),
      originals =
        readDeepResearchProgress(DEEP_ANALYSIS_PROFILE, { messages: before })?.originalsRead ?? 0;
    const rounds = before.filter((m) => m.role === 'assistant' && m.calls?.length).length + 1;
    const limits = run.definition.rootLimits;
    const start = run.definition.deadlineAt - run.definition.limits.timeoutMs;
    const modelUsed = submittedModels ?? run.rootUsage?.model;
    if (
      originals < 1 ||
      !safeInteger(modelUsed) ||
      modelUsed < rounds ||
      modelUsed > (run.rootUsage?.model as number) ||
      modelUsed * 5 >= limits.model * 4 ||
      time < start ||
      (time - start) * 5 >= run.definition.limits.timeoutMs * 4
    )
      return null;
    return { kind: MIDRUN, intent: 'deep', observedAt: time, modelUsed };
  }
  async function result(args: unknown, callId: string): Promise<ResearchIntentReceipt> {
    const snapshot = await readSnapshot();
    const first = firstCalls(snapshot?.messages ?? []);
    return (await midrun(args, callId, Date.now())) ?? firstResult(args, callId, first);
  }
  function firstResult(
    input: unknown,
    callId: string,
    first: ReturnType<typeof firstCalls>
  ): ResearchIntentReceipt {
    const args = fields(input);
    if (
      first?.length !== 1 ||
      first[0]?.id !== callId ||
      first[0]?.name !== RESEARCH_INTENT_TOOL ||
      !selection(args?.intent) ||
      Object.keys(args).length !== 1
    )
      return { kind: 'research-intent-unapplied@1' };
    return { kind: AUTO_RESEARCH_INTENT, intent: args.intent };
  }
  return {
    name: RESEARCH_INTENT_TOOL,
    recoveryVersion: readRun ? MIDRUN : AUTO_RESEARCH_INTENT,
    description:
      (readRun
        ? 'When an original source is already verified and early time/budget remains, you may use intent deep alone once for a material gap. '
        : '') +
      'Optional first-round choice for a current source lookup or a substantial multi-source synthesis. Use alone, with no other tool calls. For simple, ambiguous, or unsupported requests, skip it and continue normally. This does not change permissions or limits.',
    parameters: {
      type: 'object',
      properties: { intent: { type: 'string', enum: ['research', 'deep'] } },
      required: ['intent'],
      additionalProperties: false
    },
    validate() {}, // Malformed optional semantic selection remains unapplied; normal work can continue.
    async execute(args: unknown, { callId }: { callId: string }) {
      return result(args, callId);
    },
    async reconcile(args: unknown, { callId }: { callId: string }) {
      return readRun ? null : result(args, callId);
    },
    async verifyResult(value: unknown, { call }: { call: ResearchCall }) {
      const history = observation(value);
      const expected =
        history?.kind === MIDRUN
          ? await midrun(call.arguments, call.id, history.observedAt, history.modelUsed)
          : readRun
            ? firstResult(
                call.arguments,
                call.id,
                firstCalls((await readSnapshot())?.messages ?? [])
              )
            : await result(call.arguments, call.id);
      if (JSON.stringify(value) !== JSON.stringify(expected))
        throw Object.assign(new Error('RESEARCH_INTENT_RECEIPT_CHANGED'), {
          code: 'RESEARCH_INTENT_RECEIPT_CHANGED'
        });
    }
  };
}

const originalDigest = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const textPresent = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;
// A bounded projection of original, paired Host outcomes, not an assessment of
// whether evidence supports the conclusion. No search snippets or prose count.
export function readDeepResearchProgress(
  profile: unknown,
  snapshot: ResearchSnapshot | null | undefined,
  { deliveryReadback = false }: { deliveryReadback?: boolean } = {}
): ResearchEvidenceProgress | null {
  const messages = snapshot?.messages ?? [];
  if (
    profile !== DEEP_EVIDENCE_PROFILE &&
    (profile !== AUTO_EVIDENCE_PROFILE || readResearchIntent(messages) !== 'deep') &&
    !isDeepResearchNeedsActive(profile, messages)
  )
    return null;
  const originals = new Set<string>();
  let unavailable = 0,
    attempts = 0;
  for (let i = 0; i < messages.length; i++) {
    const group = messages[i];
    if (group.role !== 'assistant' || !Array.isArray(group.calls)) continue;
    const calls: NonNullable<ResearchHistory[number]['calls']> = group.calls;
    for (const [offset, call] of calls.entries()) {
      if (
        !['public_web_read', 'public_web_linked_pdf_page', 'read_pdf_page', 'read_page'].includes(
          call.name
        )
      )
        continue;
      const reply = messages[i + 1 + offset];
      if (reply?.role !== 'tool' || reply.callId !== call.id || reply.result?.callId !== call.id)
        continue;
      const { status, dispatched, value } = reply.result;
      if (dispatched !== true || status !== 'succeeded') continue;
      if (call.name === 'public_web_read') {
        if (
          (value?.kind === 'public-web-page@1' || value?.kind === 'public-web-page@2') &&
          originalDigest(value.originalSha256) &&
          originalDigest(value.manifestSha256) &&
          originalDigest(value.textSha256) &&
          textPresent(value.text) &&
          typeof value.url === 'string' &&
          value.url.startsWith('https://') &&
          value.page === 1 &&
          safeInteger(value.pages) &&
          value.pages >= 1
        ) {
          attempts++;
          originals.add('web:' + JSON.stringify([value.url, value.originalSha256]));
        } else if (
          value?.kind === 'public-web-page-unavailable@1' &&
          value.requestOutcome === 'no-unobserved-dispatch'
        ) {
          attempts++;
          unavailable++;
        }
      } else if (call.name === 'public_web_linked_pdf_page') {
        const prefix =
          value?.kind === 'web-pdf-original-page'
            ? 'web-pdf-page:sha256:'
            : value?.kind === 'web-pdf-original-cell@1'
              ? 'web-pdf-cell:sha256:'
              : null;
        if (
          prefix &&
          value &&
          typeof value.sourceRef === 'string' &&
          value.sourceRef.startsWith(prefix) &&
          originalDigest(value.sourceRef.slice(prefix.length)) &&
          typeof value.url === 'string' &&
          value.url.startsWith('https://') &&
          originalDigest(value.originalSha256) &&
          safeInteger(value.page) &&
          safeInteger(value.pages) &&
          value.page >= 1 &&
          value.page <= value.pages &&
          textPresent(value.text) &&
          value.sha256 === createHash('sha256').update(value.text).digest('hex')
        ) {
          attempts++;
          originals.add('linked-pdf:' + JSON.stringify([value.url, value.originalSha256]));
        } else if (value?.kind === 'web-pdf-page-unavailable@1' && value.status === 'unavailable') {
          attempts++;
          unavailable++;
        }
      } else if (
        typeof value?.sourceId === 'string' &&
        typeof value.documentId === 'string' &&
        safeInteger(value.page) &&
        value.page > 0 &&
        originalDigest(value.sha256) &&
        textPresent(value.text) &&
        (call.name !== 'read_pdf_page' || originalDigest(value.pdf?.originalSha256))
      ) {
        attempts++;
        originals.add('local:' + value.sourceId);
      }
    }
  }
  const phase =
    snapshot?.phase === 'terminal'
      ? snapshot.status === 'completed' && deliveryReadback
        ? 'delivered'
        : snapshot.status === 'completed'
          ? 'delivery-unverified'
          : 'stopped'
      : originals.size
        ? 'originals-read'
        : attempts
          ? 'sources-checked'
          : snapshot?.rounds
            ? 'collecting'
            : 'awaiting-first-proposal';
  return {
    schemaVersion: DEEP_EVIDENCE_REVISION,
    phase,
    originalsRead: originals.size,
    settledSourceChecks: attempts,
    unavailableSourceChecks: unavailable
  };
}
export function deepResearchInstruction(
  observed: ResearchEvidenceProgress | null | undefined,
  lastOpportunity?: boolean
): string | null {
  if (!observed) return null;
  const fact = observed.originalsRead
    ? 'Original sources have been acquired. Compare their dates and scope, resolve the material gaps, and distinguish evidence from inference.'
    : observed.unavailableSourceChecks
      ? 'An original-source check settled without readable content. Do not cite that source as read. Use an authorized alternative only if it helps a material gap.'
      : 'No original source is recorded yet. Check material claims against available authorized originals; do not substitute discovery snippets for originals.';
  const mixed =
    observed.originalsRead && observed.unavailableSourceChecks
      ? ' Other original-source checks settled without readable material; do not cite unread sources.'
      : '';
  return (
    '[Deep research evidence state] ' +
    fact +
    mixed +
    (lastOpportunity
      ? ' This is the last remaining Main round under the current counters. Synthesize the best supported final answer now and state gaps.'
      : ' Return a coherent answer when usable evidence is sufficient; do not wait to spend the balance.')
  );
}

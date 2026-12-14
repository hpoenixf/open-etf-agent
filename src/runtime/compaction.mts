import { validateNote, noteRef as contentNoteRef } from './working-note.mts';
import type { DerivedWorkingNote } from './working-note.mts';
import { projectMemory } from '../memory/projection.mts';
import { isNativeMemoryTool } from '../memory/tools.mts';
import { projectContext } from './context.mts';
import type { ContextProjectionOptions } from './context.mts';
import { validateSource, sha256 } from '../artifacts/source.mts';

type WireObject = Record<string, unknown>;
type Awaitable<T> = T | PromiseLike<T>;

type History = ContextProjectionOptions['messages'];
type HistoryMessage = History[number];
type HistoricalCall = NonNullable<HistoryMessage['calls']>[number];
type HistoricalResult = NonNullable<HistoryMessage['result']>;
type AssistantCalls = HistoryMessage & { role: 'assistant'; calls: HistoricalCall[] };
type ToolMessage = HistoryMessage & { role: 'tool'; callId: string; result: HistoricalResult };

type CallGroup = {
  start: number;
  end: number;
  calls: HistoricalCall[];
  values: ToolMessage[];
};
type SourceReference = WireObject & { sourceId: string; resultRef: string };
// These dependencies are passed back to their authority; the original values
// can be read from unknown tool payloads before the Host validates the note.
type MemoryDependency = {
  libraryId?: unknown;
  id?: unknown;
  revision?: unknown;
  sha256?: unknown;
};
type WorkingNote = {
  kind: 'derived-working-note';
  text: string;
  sourceRefs: SourceReference[];
  memoryRefs: MemoryDependency[];
  callIds: string[];
  basisHash: string;
  origin: 'derived-summary';
  semanticStatus: 'unreviewed';
};

export type CompactionFrontier = Readonly<{
  schemaVersion: 'compaction-frontier@1';
  noteRef: string;
  messageCount: number;
  basisHash: string;
}>;

type ContextProjectionRequest = Pick<
  Partial<ContextProjectionOptions>,
  | 'messages'
  | 'maxBytes'
  | 'lookupSource'
  | 'projectOwnedResult'
  | 'projectOwnedCall'
  | 'additionalBudget'
> & { allowUnfitted?: boolean };

// Legacy JS can omit fields. At this one adapter let the actual shared
// projector validate them in its established order rather than pre-coercing.
const projectHistory = (request: ContextProjectionRequest): Promise<History> =>
  projectContext(request as ContextProjectionOptions);

type SummaryInput = { groups: HistoryMessage[][] };
type SummaryInvocation = SummaryInput & { reservation?: unknown; signal: AbortSignal };
type NoteReceipt = { resultRef?: string };
type EncodedBudget = NonNullable<ContextProjectionOptions['additionalBudget']>;
type Pressure = { beforeBytes: number; noGainHash?: string | null; scope: unknown };
type CompactionMode =
  | { pressure?: undefined; additionalBudget?: EncodedBudget }
  | { pressure: Pressure; additionalBudget: EncodedBudget };

export type CompactionOptions = {
  messages: History;
  maxBytes: number;
  lookupSource: (sourceId: string) => Awaitable<SourceReference | null | undefined>;
  projectOwnedResult?: ContextProjectionOptions['projectOwnedResult'];
  projectOwnedCall?: ContextProjectionOptions['projectOwnedCall'];
  rootBudget: { claim: (kind: 'model') => unknown };
  summarize: (input: SummaryInvocation) => Awaitable<unknown>;
  saveNote: (
    note: WorkingNote,
    options: { signal?: AbortSignal }
  ) => Awaitable<NoteReceipt | undefined | null>;
  signal?: AbortSignal;
  lookupMemoryState?: (
    ref: MemoryDependency
  ) => Awaitable<(MemoryDependency & { active?: unknown }) | null | undefined>;
  canCompactHistory?: (call: HistoricalCall, result: HistoricalResult) => Awaitable<unknown>;
  summaryTimeoutMs?: number;
  reserveSummary?: (input: SummaryInput) => Awaitable<unknown>;
  frontier?: CompactionFrontier | null;
  readNote?: (ref: string) => Awaitable<unknown>;
  allowSummary?: boolean;
  summaryInputFits?: (input: SummaryInput) => boolean;
} & CompactionMode;

type FallbackStatus =
  | 'cancelled'
  | 'no-eligible-group'
  | 'source-stale'
  | 'memory-stale'
  | 'no-backed-material'
  | 'frontier-memory-excluded'
  | 'frontier-stale'
  | 'frontier-ineligible'
  | 'frontier-no-new-evidence'
  | 'summary-budget-exhausted'
  | 'unchanged-no-net-saving'
  | 'no-net-saving'
  | 'summary-input-capacity'
  | 'budget-exhausted'
  | 'summary-timeout'
  | 'summary-failed'
  | 'stale'
  | 'invalid-summary'
  | 'persistence-failed'
  | 'invalid-note-receipt';

type CompactionSuccess = {
  messages: History;
  observation: { status: 'applied' | 'reused'; beforeBytes: number; afterBytes: number };
  noteRef: string;
  frontier: CompactionFrontier;
};

type CompactionFallback = {
  messages: History;
  observation: { status: FallbackStatus; persistedNoteRef?: string };
  noteRef: null;
  frontier: CompactionFrontier | null;
};

export type CompactionOutcome = (CompactionFallback | CompactionSuccess) & { noGainHash?: string };

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
function isWireObject(value: unknown): value is WireObject {
  return value !== null && typeof value === 'object';
}
const errorCode = (error: unknown) => (error as { code?: unknown } | null | undefined)?.code;
async function boundedSummary(
  summarize: CompactionOptions['summarize'],
  input: Omit<SummaryInvocation, 'signal'>,
  parentSignal: AbortSignal | undefined,
  timeoutMs: number
): Promise<unknown> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const abort = () => controller.abort(parentSignal?.reason);
  if (parentSignal?.aborted) abort();
  else parentSignal?.addEventListener('abort', abort, { once: true });
  const timeout = Object.assign(new Error('Summary timed out'), { code: 'SUMMARY_TIMEOUT' });
  let stop: (() => void) | undefined;
  try {
    controller.signal.throwIfAborted();
    timer = setTimeout(() => controller.abort(timeout), timeoutMs);
    const cancelled = new Promise<never>((_, reject) => {
      stop = () => reject(controller.signal.reason);
      controller.signal.addEventListener('abort', stop, { once: true });
    });
    return await Promise.race([
      Promise.resolve().then(() => summarize({ ...input, signal: controller.signal })),
      cancelled
    ]);
  } finally {
    clearTimeout(timer);
    parentSignal?.removeEventListener('abort', abort);
    if (stop) controller.signal.removeEventListener('abort', stop);
  }
}
const identityKeys = ['sourceId', 'documentId', 'name', 'version', 'page', 'sha256', 'mediaType'];
const memoryKinds = new Set<unknown>([
  'memory-entry',
  'memory-write-receipt',
  'memory-search-results',
  'memory-metadata-list',
  'memory-unavailable',
  'memory-partial-effect',
  'memory-status',
  'memory-status-list',
  'unavailable-memory-projection'
]);
function carriesTypedMemory(value: unknown): boolean {
  if (!isWireObject(value)) return false;
  if (
    memoryKinds.has(value.kind) ||
    ((value.kind === 'derived-working-note' || value.kind === 'unavailable-derived-note') &&
      ((value.memoryRefs as { length?: number } | null | undefined)?.length as number) > 0)
  )
    return true;
  return Object.values(value).some(carriesTypedMemory);
}
export function compactWorkingView(options: CompactionOptions): Promise<CompactionOutcome>;
export async function compactWorkingView({
  messages,
  maxBytes,
  lookupSource,
  projectOwnedResult,
  projectOwnedCall,
  additionalBudget,
  rootBudget,
  summarize,
  saveNote,
  signal,
  lookupMemoryState,
  canCompactHistory,
  summaryTimeoutMs = 2000,
  reserveSummary,
  frontier,
  readNote,
  allowSummary = true,
  summaryInputFits,
  pressure
}: Partial<CompactionOptions> = {}): Promise<CompactionOutcome> {
  if (!Number.isSafeInteger(summaryTimeoutMs) || summaryTimeoutMs < 1 || summaryTimeoutMs > 120000)
    throw new Error('Invalid summary timeout');
  if (
    typeof summarize !== 'function' ||
    typeof saveNote !== 'function' ||
    typeof rootBudget?.claim !== 'function'
  )
    throw new Error('Invalid compaction configuration');
  if (typeof allowSummary !== 'boolean') throw new Error('Invalid summary allowance');
  const basis = sha256(JSON.stringify(messages));
  // Reuse this Run's frozen Host projection. Keep the original raw-budget
  // baseline for summary material: applying Main's encoded budget here would
  // turn more source bodies into references and change summary input/dispatch.
  // Every returned view must still satisfy the encoded request budget below.
  const context = {
    maxBytes,
    lookupSource,
    projectOwnedResult,
    projectOwnedCall,
    additionalBudget
  };
  const baseline = await projectHistory({
    messages,
    maxBytes,
    lookupSource,
    projectOwnedResult,
    projectOwnedCall,
    ...(pressure ? { allowUnfitted: true } : {})
  });
  // The existing context projector validates the original history and budget.
  // Keep its validation order and error contract at the JavaScript boundary.
  const history = messages as History;
  const budget = maxBytes as number;
  const resolveSource = lookupSource as CompactionOptions['lookupSource'];
  const gains = (candidate: History) =>
    pressure
      ? (additionalBudget as EncodedBudget).measure(candidate) < pressure.beforeBytes
      : bytes(candidate) < bytes(baseline);
  const fits = (view: History) => {
    if (bytes(view) > budget) return false;
    if (!additionalBudget) return true;
    const size = additionalBudget.measure(view);
    if (!Number.isSafeInteger(size) || size < 0)
      throw new Error('Invalid encoded context measurement');
    return size <= additionalBudget.maxBytes;
  };
  let retainedFrontier: CompactionFrontier | null = null;
  const fallback = async (
    status: FallbackStatus,
    extra: { persistedNoteRef?: string } = {}
  ): Promise<CompactionFallback> => ({
    messages: await projectHistory({
      messages: lookupMemoryState
        ? await projectMemory({ messages, lookupState: lookupMemoryState })
        : messages,
      ...context,
      ...(pressure ? { allowUnfitted: true } : {})
    }),
    observation: { status, ...extra },
    noteRef: null,
    frontier: retainedFrontier ? structuredClone(retainedFrontier) : null
  });
  if (signal?.aborted) return fallback('cancelled');
  const groups: CallGroup[] = [];
  for (let i = 0; i < baseline.length; i++) {
    const message = baseline[i];
    if (message.role === 'assistant' && Array.isArray(message.calls)) {
      const start = i;
      const count = message.calls.length;
      // projectContext has already checked that each result matches the call ID.
      const values = baseline.slice(i + 1, i + count + 1) as ToolMessage[];
      groups.push({ start, end: i + count, calls: message.calls, values });
      i += count;
    }
  }
  const eligible: CallGroup[] = [];
  // Unknown or effectful groups remain exact. Eligibility is trusted Host policy,
  // never inferred from a successful value or a model-provided marker.
  if (typeof canCompactHistory === 'function')
    for (const group of groups.slice(0, -1)) {
      let allowed = group.values.every((message) => message.result.status === 'succeeded');
      if (allowed)
        for (let offset = 0; offset < group.calls.length; offset++) {
          const call = (history[group.start] as AssistantCalls).calls[offset],
            result = (history[group.start + offset + 1] as ToolMessage).result;
          // A summary serializes its groups into ordinary text, outside the typed
          // Memory guard at provider dispatch. Keep the whole group typed in Main.
          if (
            isNativeMemoryTool(call.name) ||
            carriesTypedMemory(call) ||
            carriesTypedMemory(result)
          ) {
            allowed = false;
            break;
          }
          if ((await canCompactHistory(structuredClone(call), structuredClone(result))) !== true) {
            allowed = false;
            break;
          }
        }
      if (allowed) eligible.push(group);
    }
  if (!eligible.length) return fallback('no-eligible-group');
  const sourceRefs = new Map<string, SourceReference>();
  const memoryRefs = new Map<string, MemoryDependency>();
  const callIds: string[] = [];
  async function collect(
    value: unknown,
    sources = sourceRefs,
    memories = memoryRefs
  ): Promise<void> {
    if (!isWireObject(value)) return;
    if (value.kind === 'memory-entry')
      memories.set(JSON.stringify([value.libraryId, value.id, value.revision]), {
        libraryId: value.libraryId,
        id: value.id,
        revision: value.revision,
        sha256: value.sha256
      });
    if (value.kind === 'derived-working-note') {
      for (const ref of (value.memoryRefs || []) as Iterable<MemoryDependency>)
        memories.set(JSON.stringify([ref.libraryId, ref.id, ref.revision]), structuredClone(ref));
      for (const ref of (value.sourceRefs || []) as Iterable<WireObject>)
        await collect({ ...ref, kind: 'stored-source-ref' }, sources, memories);
      return;
    }
    if (typeof value.sourceId === 'string' && typeof value.resultRef === 'string') {
      const ref = await resolveSource(value.sourceId);
      if (
        !ref ||
        ref.resultRef !== value.resultRef ||
        identityKeys.some((key) => ref[key] !== value[key])
      )
        throw new Error('Compaction source identity mismatch');
      if (value.text !== undefined) validateSource(value);
      else if (value.kind !== 'stored-source-ref')
        throw new Error('Invalid compaction source representation');
      sources.set(ref.resultRef, structuredClone(ref));
    }
    for (const item of Object.values(value))
      if (item && typeof item === 'object')
        if (Array.isArray(item)) {
          for (const child of item) await collect(child, sources, memories);
        } else await collect(item, sources, memories);
  }
  try {
    for (const group of eligible) {
      for (const call of group.calls) callIds.push(call.id);
      for (const message of group.values) await collect(message.result.value);
    }
  } catch (error) {
    if (frontier) return fallback('source-stale');
    throw error;
  }
  async function memoriesCurrent(): Promise<boolean> {
    if (!memoryRefs.size) return true;
    if (typeof lookupMemoryState !== 'function')
      throw new Error('Explicit Memory state unavailable for compaction');
    for (const ref of memoryRefs.values()) {
      const state = await lookupMemoryState(ref);
      if (
        !state ||
        state.libraryId !== ref.libraryId ||
        state.id !== ref.id ||
        state.active !== true ||
        state.revision !== ref.revision ||
        (ref.sha256 !== undefined && state.sha256 !== ref.sha256)
      )
        return false;
    }
    return true;
  }
  if (!(await memoriesCurrent())) return fallback('memory-stale');
  if (!sourceRefs.size && !memoryRefs.size) return fallback('no-backed-material');
  const noteFor = (text: string): WorkingNote => ({
    kind: 'derived-working-note',
    text,
    sourceRefs: [...sourceRefs.values()],
    memoryRefs: [...memoryRefs.values()],
    callIds,
    basisHash: basis,
    origin: 'derived-summary',
    semanticStatus: 'unreviewed'
  });
  const provisional = 'note:sha256:' + '0'.repeat(64);
  function view(
    note: WorkingNote | DerivedWorkingNote,
    basisHash: string,
    resultRef: string,
    selected = eligible
  ): HistoryMessage[] {
    const projectedId = 'projection-' + basisHash.slice(0, 24);
    const out: HistoryMessage[] = [];
    const replaced = new Map(selected.map((group) => [group.start, group]));
    let inserted = false;
    for (let i = 0; i < baseline.length; i++) {
      const group = replaced.get(i);
      if (!group) {
        out.push(structuredClone(baseline[i]));
        continue;
      }
      if (!inserted) {
        out.push(
          {
            role: 'assistant',
            projectionOnly: true,
            calls: [{ id: projectedId, name: 'read_note', arguments: { resultRef } }]
          },
          {
            role: 'tool',
            projectionOnly: true,
            callId: projectedId,
            result: {
              callId: projectedId,
              status: 'projected',
              dispatched: false,
              value: { ...note, resultRef }
            }
          }
        );
        inserted = true;
      }
      i = group.end;
    }
    return out;
  }
  // A frontier is a reference to a verified immutable note, never a second
  // history. Rebuild its projection from the original covered call groups.
  let reused: CompactionSuccess | undefined;
  if (frontier !== undefined && frontier !== null) {
    if (
      !frontier ||
      Object.keys(frontier).sort().join(',') !== 'basisHash,messageCount,noteRef,schemaVersion' ||
      frontier.schemaVersion !== 'compaction-frontier@1' ||
      !Number.isSafeInteger(frontier.messageCount) ||
      frontier.messageCount < 1 ||
      frontier.messageCount > history.length ||
      typeof readNote !== 'function'
    )
      throw new Error('Invalid compaction frontier');
    const note = validateNote(await readNote(frontier.noteRef));
    if (contentNoteRef(note) !== frontier.noteRef || note.basisHash !== frontier.basisHash)
      throw new Error('Compaction frontier note identity mismatch');
    if (note.memoryRefs.length) return fallback('frontier-memory-excluded');
    if (sha256(JSON.stringify(history.slice(0, frontier.messageCount))) !== frontier.basisHash)
      return fallback('frontier-stale');
    const ids = new Set(note.callIds),
      covered = eligible.filter((group) => group.calls.some((call) => ids.has(call.id)));
    if (
      covered.some(
        (group) =>
          group.end >= frontier.messageCount || group.calls.some((call) => !ids.has(call.id))
      ) ||
      covered.flatMap((group) => group.calls).length !== ids.size
    )
      return fallback('frontier-ineligible');
    const oldSources = new Map<string, SourceReference>(),
      oldMemories = new Map<string, MemoryDependency>();
    for (const group of covered)
      for (const message of group.values)
        await collect(message.result.value, oldSources, oldMemories);
    if (
      note.sourceRefs.length !== oldSources.size ||
      note.sourceRefs.some((ref) => {
        const old = typeof ref.resultRef === 'string' ? oldSources.get(ref.resultRef) : undefined;
        return !old || identityKeys.some((key) => old[key] !== ref[key]);
      }) ||
      note.memoryRefs.length !== oldMemories.size ||
      note.memoryRefs.some((ref) => {
        const old = oldMemories.get(JSON.stringify([ref.libraryId, ref.id, ref.revision]));
        return !old || old.sha256 !== ref.sha256;
      })
    )
      throw new Error('Compaction frontier dependencies mismatch');
    for (const ref of note.memoryRefs) {
      const current = await lookupMemoryState?.(ref);
      if (
        !current ||
        !current.active ||
        current.libraryId !== ref.libraryId ||
        current.id !== ref.id ||
        current.revision !== ref.revision ||
        (ref.sha256 !== undefined && current.sha256 !== ref.sha256)
      )
        return fallback('memory-stale');
    }
    retainedFrontier = structuredClone(frontier);
    const projection = view(note, frontier.basisHash, frontier.noteRef, covered);
    if (fits(projection) && (!pressure || gains(projection)))
      reused = {
        messages: projection,
        observation: {
          status: 'reused',
          beforeBytes: bytes(baseline),
          afterBytes: bytes(projection)
        },
        noteRef: frontier.noteRef,
        frontier: structuredClone(frontier)
      };
    const novel =
      [...sourceRefs.keys()].some((key) => !oldSources.has(key)) ||
      [...memoryRefs.keys()].some((key) => !oldMemories.has(key));
    if (!novel) return reused ?? fallback('frontier-no-new-evidence');
  }
  if (!allowSummary) return reused ?? fallback('summary-budget-exhausted');
  // Every valid nonblank summary encodes at least one UTF-8 byte. Use the exact
  // candidate envelope, not an estimated saving that ignores its provenance.
  // Passing this bound is not approval: the actual summary is checked below.
  const minimum = view(noteFor('x'), basis, provisional);
  const summaryInput: SummaryInput = {
    groups: structuredClone(eligible.map((group) => baseline.slice(group.start, group.end + 1)))
  };
  const candidateHash = pressure
    ? sha256(JSON.stringify([pressure.scope, summaryInput.groups, frontier?.noteRef ?? null]))
    : null;
  if (candidateHash && candidateHash === pressure?.noGainHash)
    return reused ?? fallback('unchanged-no-net-saving');
  async function noGain(cache: boolean): Promise<CompactionOutcome> {
    const result = (pressure && reused) || (await fallback('no-net-saving'));
    return cache && candidateHash ? { ...result, noGainHash: candidateHash } : result;
  }
  if (!gains(minimum)) return noGain(true);
  if (!fits(minimum)) return noGain(false);
  let reservation: unknown;
  if (summaryInputFits !== undefined) {
    if (typeof summaryInputFits !== 'function')
      throw new Error('Invalid summary input measurement');
    if (!summaryInputFits(summaryInput)) return fallback('summary-input-capacity');
  }
  try {
    if (reserveSummary !== undefined) {
      if (typeof reserveSummary !== 'function') throw new Error('Invalid summary reservation');
      reservation = await reserveSummary(summaryInput);
    } else await rootBudget.claim('model');
  } catch (error) {
    if (errorCode(error) !== 'ROOT_BUDGET_EXHAUSTED' && reserveSummary !== undefined) throw error;
    return fallback('budget-exhausted');
  }
  let text: unknown;
  try {
    text = await boundedSummary(
      summarize,
      { ...summaryInput, ...(reserveSummary ? { reservation } : {}) },
      signal,
      summaryTimeoutMs
    );
  } catch (error) {
    return fallback(
      signal?.aborted
        ? 'cancelled'
        : errorCode(error) === 'SUMMARY_TIMEOUT'
          ? 'summary-timeout'
          : 'summary-failed'
    );
  }
  if (signal?.aborted) return fallback('cancelled');
  if (sha256(JSON.stringify(messages)) !== basis) return fallback('stale');
  if (!(await memoriesCurrent())) return fallback('memory-stale');
  if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text) > 4096)
    return fallback('invalid-summary');
  const note = noteFor(text);
  const candidate = view(note, note.basisHash, provisional);
  if (!gains(candidate)) return noGain(true);
  if (!fits(candidate)) return noGain(false);
  let receipt: NoteReceipt | null | undefined;
  try {
    receipt = await saveNote(structuredClone(note), { signal });
  } catch {
    return fallback(signal?.aborted ? 'cancelled' : 'persistence-failed');
  }
  if (signal?.aborted) return fallback('cancelled', { persistedNoteRef: receipt?.resultRef });
  if (sha256(JSON.stringify(messages)) !== basis)
    return fallback('stale', { persistedNoteRef: receipt?.resultRef });
  if (!(await memoriesCurrent()))
    return fallback('memory-stale', { persistedNoteRef: receipt?.resultRef });
  if (!/^note:sha256:[a-f0-9]{64}$/.test(receipt?.resultRef as string))
    return fallback('invalid-note-receipt');
  // Keep the existing RegExp coercion contract for the JS adapter. The Host
  // itself only mints string result refs.
  const resultRef = (receipt as { resultRef: string }).resultRef;
  const result = view(note, note.basisHash, resultRef);
  return {
    messages: result,
    observation: { status: 'applied', beforeBytes: bytes(baseline), afterBytes: bytes(result) },
    noteRef: resultRef,
    frontier: {
      schemaVersion: 'compaction-frontier@1',
      noteRef: resultRef,
      messageCount: history.length,
      basisHash: basis
    }
  };
}

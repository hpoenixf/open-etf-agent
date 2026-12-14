import type {
  Gateway,
  Hooks,
  SessionPort,
  NativePort,
  Claim,
  DurableEvents,
  Budget,
  MemoryLookup
} from './contracts.mts';
import { validateExecutionProfile } from './execution-profile.mts';
import { canonical } from './checkpoint.mts';
import { DOCUMENT_REVOCATION_PROFILE, normalizeDocumentCatalog } from '../artifacts/source.mts';
import { PUBLICATION_BINDING } from '../artifacts/publication.mts';
import { normalizePdfSnapshot } from '../pdf/input.mts';
import { isResearchToolMenu } from '../tools/research-tool-menu.mts';
import {
  validateSchedule,
  scheduleRunId,
  hasScheduleComposition,
  validateScheduleCompositionScope
} from '../schedule/schedule.mts';

const failure = (code: string) => Object.assign(new Error(code), { code });

type Binding = Readonly<{ id: string; version: string }>;
type Limits = { maxRounds: number; maxTools: number; timeoutMs: number };
type Authority = Readonly<{ authorityId: string; libraryId: string }>;
type ProtectedRun = Readonly<{
  parentRunId: string | null;
  rootId: string;
  runId: string;
  definition: { config: { documentProtection?: unknown } };
  snapshot: {
    phase: string;
    proposal?: { calls?: readonly { name: string }[] } | null;
    cursor: number;
  };
}>;
type ProtectedStore = {
  documentAuthority(): Authority;
  consumeProtectedSource(runId: string, source: unknown, ref: unknown): unknown;
  protectedDependencies(runId: string): unknown;
  protectedOutput(runId: string): unknown;
  verifyProtectedQueryResult(runId: string, call: unknown, value: unknown): unknown;
};
type Store = SessionPort &
  ProtectedStore &
  NativePort<ProtectedStore> & {
    readonly schemaVersion: number;
    validateCheckpoint(value: unknown): unknown;
  };
type Durable = DurableEvents &
  Readonly<{
    store: Store;
    bindings: {
      readonly plugins: readonly unknown[];
      readonly adapters: readonly Binding[];
      readonly gateway: { readonly mode: string };
    };
    runId?: string;
    parentRunId?: string | null;
    rootId?: string;
    deadlineAt?: number;
    rootLimits?: { readonly tool: number; readonly model: number };
    checkpointAccess?: string;
  }>;
type WorkingInput = Readonly<{
  memoryLibrary?: { readonly libraryId: string; state(id: unknown): ReturnType<MemoryLookup> };
  compaction?: Readonly<{
    mode?: 'gateway';
    summarize?: (input: unknown) => unknown;
    thresholdBytes: number;
    maxSummaryRounds?: number;
    pressureMode?: string;
    encodedMaxBytes?: number;
    summaryTimeoutMs?: number;
  }>;
}>;
export type ScheduleOperation =
  | { readonly kind: 'confirm'; readonly schedule: unknown }
  | {
      readonly kind: 'materialize';
      readonly schedule: unknown;
      readonly reference: unknown;
      readonly reportFresh: boolean;
    };
export type Input = Readonly<{
  question: string;
  gateway: Gateway;
  outputRoot?: string;
  requireReport?: boolean;
  reportDelivery?: string;
  signal?: AbortSignal;
  hostSignal?: AbortSignal;
  limits?: Partial<Limits>;
  extensions?: readonly { readonly name: string; readonly recoveryVersion?: string }[];
  hooks?: Hooks;
  plugins?: readonly unknown[];
  rootBudget?: Budget;
  allowedTools?: readonly string[];
  allowedDocuments?: readonly string[];
  taskId?: string | null;
  contextBytes?: number;
  contextWorkingSetBytes?: number;
  workingInput?: WorkingInput;
  durable?: Durable;
  publication?: boolean;
  pdfInput?: { readonly snapshot?: unknown };
  taskTime?: {
    readonly anchorInstant?: string;
    readonly timeZone: string;
    readonly marketCalendar?: unknown;
  };
  ordinaryResponse?: boolean;
  documentProtection?: boolean;
  documentCatalog?: unknown;
  interaction?: { readonly maxQuestions: number };
  hostProjection?: string;
  knowledgeQueryEffects?: unknown;
  researchProfile?: unknown;
  reasoningEffort?: string;
  observeToolResult?: (event: unknown) => unknown;
  chartPromptRevision?: string;
  researchControl?: string;
  dailyBriefBudget?: string;
  directResponses?: boolean;
  toolMenu?: import('../tools/research-tool-menu.mts').ResearchToolMenu;
}>;

// Admission and execution deliberately share a single normalized view.
// Preparing options does not inspect a run, claim a lease or activate plugins.
export async function prepareRuntime(
  {
    question,
    gateway,
    outputRoot = 'runs',
    requireReport = false,
    reportDelivery,
    signal,
    hostSignal,
    limits = {},
    extensions = [],
    hooks,
    plugins,
    rootBudget,
    allowedTools,
    allowedDocuments,
    taskId = null,
    contextBytes,
    contextWorkingSetBytes,
    workingInput,
    durable,
    publication = false,
    pdfInput,
    taskTime,
    ordinaryResponse = false,
    documentProtection = false,
    documentCatalog,
    interaction,
    hostProjection,
    knowledgeQueryEffects,
    researchProfile,
    reasoningEffort,
    observeToolResult,
    chartPromptRevision,
    researchControl,
    dailyBriefBudget,
    directResponses,
    toolMenu
  }: Input,
  submitting: boolean,
  scheduleOperation?: ScheduleOperation
) {
  if (pdfInput?.snapshot !== undefined) {
    if (Object.keys(pdfInput).length !== 1) throw failure('PDF_INVALID_INPUT');
    pdfInput = Object.freeze({ snapshot: normalizePdfSnapshot(pdfInput.snapshot) });
  }
  documentCatalog =
    documentCatalog === undefined ? undefined : normalizeDocumentCatalog(documentCatalog);
  if (documentCatalog && documentProtection) throw failure('CUSTOM_PROTECTED_CATALOG_UNSUPPORTED');
  if (scheduleOperation) {
    const schedule = validateSchedule(scheduleOperation.schedule),
      runId = scheduleRunId(schedule);
    const expectedTime = { anchorInstant: schedule.scheduledInstant, timeZone: schedule.timeZone },
      expectedDeadline = Date.parse(schedule.scheduledInstant) + (limits.timeoutMs ?? 120000);
    if (
      durable?.store?.schemaVersion !== 5 ||
      (durable.runId !== undefined && durable.runId !== runId) ||
      (durable.deadlineAt !== undefined && durable.deadlineAt !== expectedDeadline) ||
      (taskTime !== undefined && canonical(taskTime) !== canonical(expectedTime))
    )
      throw failure('SCHEDULE_BINDING_MISMATCH');
    durable = { ...durable, runId, deadlineAt: expectedDeadline };
    taskTime = expectedTime;
  }
  if (toolMenu !== undefined) {
    if (
      !isResearchToolMenu(toolMenu) ||
      !Array.isArray(allowedTools) ||
      hooks ||
      plugins?.length ||
      documentProtection ||
      scheduleOperation ||
      durable?.parentRunId
    )
      throw failure('INVALID_RESEARCH_TOOL_MENU');
    toolMenu = structuredClone(toolMenu);
  }
  if (
    typeof question !== 'string' ||
    !question.trim() ||
    (hostProjection === undefined && Buffer.byteLength(question) > 16000) ||
    typeof gateway?.next !== 'function'
  )
    throw failure('INVALID_INPUT');
  if (
    gateway.admission === 'shared-admission@1' &&
    (!durable ||
      (workingInput?.compaction && workingInput.compaction.mode !== 'gateway') ||
      (durable.parentRunId && typeof gateway.bindRun !== 'function'))
  )
    throw failure('ADMISSION_EXECUTION_UNSUPPORTED');
  if (
    taskTime !== undefined &&
    (!taskTime ||
      typeof taskTime !== 'object' ||
      Array.isArray(taskTime) ||
      Object.keys(taskTime).some(
        (key) => !['anchorInstant', 'timeZone', 'marketCalendar'].includes(key)
      ))
  )
    throw failure('INVALID_TASK_TIME_INPUT');
  const budget = { maxRounds: 24, maxTools: 64, timeoutMs: 120000, ...limits };
  for (const [key, value] of Object.entries(budget))
    if (
      !['maxRounds', 'maxTools', 'timeoutMs'].includes(key) ||
      !Number.isSafeInteger(value) ||
      value < 1 ||
      value > (key === 'timeoutMs' ? 3600000 : 1000)
    )
      throw failure('INVALID_LIMIT');
  if (
    reportDelivery !== undefined &&
    (reportDelivery !== 'artifact-required@1' ||
      !requireReport ||
      !publication ||
      !durable ||
      durable.parentRunId ||
      durable.store?.schemaVersion === 5 ||
      documentProtection ||
      scheduleOperation)
  )
    throw failure('INVALID_REPORT_DELIVERY');
  if (
    hostProjection !== undefined &&
    !['host-results@1', 'host-results@2', 'host-results@3'].includes(hostProjection)
  )
    throw failure('INVALID_HOST_PROJECTION');
  if (
    contextWorkingSetBytes !== undefined &&
    (!Number.isSafeInteger(contextWorkingSetBytes) ||
      contextWorkingSetBytes < 1 ||
      contextWorkingSetBytes > 1048576)
  )
    throw failure('INVALID_CONTEXT_WORKING_SET');
  if (
    contextBytes !== undefined &&
    (!Number.isSafeInteger(contextBytes) || contextBytes < 1 || contextBytes > 1048576)
  )
    throw failure('INVALID_CONTEXT_LIMIT');
  if (
    workingInput !== undefined &&
    (!workingInput ||
      typeof workingInput !== 'object' ||
      Object.keys(workingInput).some((key) => !['memoryLibrary', 'compaction'].includes(key)))
  )
    throw failure('INVALID_WORKING_INPUT');
  if (
    workingInput?.memoryLibrary &&
    (typeof workingInput.memoryLibrary.libraryId !== 'string' ||
      typeof workingInput.memoryLibrary.state !== 'function')
  )
    throw failure('INVALID_MEMORY_LIBRARY');
  if (
    workingInput?.compaction &&
    (![undefined, 'gateway'].includes(workingInput.compaction.mode) ||
      (workingInput.compaction.mode === 'gateway'
        ? !durable || workingInput.compaction.summarize !== undefined
        : typeof workingInput.compaction.summarize !== 'function') ||
      !Number.isSafeInteger(workingInput.compaction.thresholdBytes) ||
      workingInput.compaction.thresholdBytes < 1 ||
      workingInput.compaction.thresholdBytes > 1048576)
  )
    throw failure('INVALID_COMPACTION');
  if (
    workingInput?.compaction?.maxSummaryRounds !== undefined &&
    (workingInput.compaction.mode !== 'gateway' ||
      !Number.isSafeInteger(workingInput.compaction.maxSummaryRounds) ||
      workingInput.compaction.maxSummaryRounds < 1 ||
      workingInput.compaction.maxSummaryRounds > 24)
  )
    throw failure('INVALID_COMPACTION');
  if (knowledgeQueryEffects !== undefined || durable?.store.schemaVersion === 7) {
    if (
      !durable ||
      durable.store.schemaVersion !== 7 ||
      !knowledgeQueryEffects ||
      durable.parentRunId ||
      ordinaryResponse ||
      documentProtection ||
      scheduleOperation ||
      hooks ||
      plugins?.length ||
      workingInput ||
      pdfInput ||
      extensions.length !== 1 ||
      extensions[0].name !== 'knowledge_query' ||
      extensions[0].recoveryVersion !== 'local-knowledge-query@1'
    )
      throw failure('KNOWLEDGE_QUERY_SCOPE');
  }
  if (
    durable &&
    (typeof durable.store?.create !== 'function' ||
      rootBudget ||
      !durable.bindings ||
      durable.bindings.gateway.mode !== gateway.mode)
  )
    throw failure('INVALID_DURABLE_CONFIGURATION');
  if (durable?.checkpointAccess !== undefined && durable.checkpointAccess !== 'postgres-async@1')
    throw failure('INVALID_CHECKPOINT_ACCESS');
  if (
    pdfInput !== undefined &&
    !pdfInput?.snapshot &&
    (durable || submitting || hostSignal !== undefined)
  )
    throw failure('PDF_ACTIVE_RECOVERY_UNSUPPORTED');
  if (durable?.store.schemaVersion === 5 && hasScheduleComposition(durable.bindings)) {
    if (
      durable.parentRunId ||
      hooks ||
      extensions.some(
        (tool) => !['memory_search', 'memory_read', 'memory_list'].includes(tool.name)
      )
    )
      throw failure('SCHEDULE_SCOPE_UNSUPPORTED');
    validateScheduleCompositionScope(
      {
        requireReport,
        publication: publication ? 'publication@1' : undefined,
        ordinaryResponse,
        documentProtection,
        workingInput,
        allowedTools,
        allowedDocuments
      },
      durable.bindings
    );
  } else if (
    durable?.store.schemaVersion === 5 &&
    (documentCatalog !== undefined ||
      durable.parentRunId ||
      plugins ||
      hooks ||
      extensions.length ||
      workingInput ||
      pdfInput !== undefined ||
      ordinaryResponse ||
      documentProtection ||
      !publication ||
      !requireReport ||
      canonical(allowedTools) !== canonical(['read_page', 'save_report']) ||
      canonical(allowedDocuments) !== canonical(['atlas-a', 'atlas-b']))
  )
    throw failure('SCHEDULE_SCOPE_UNSUPPORTED');
  const protectedMode = documentProtection === true;
  const asyncCheckpoint =
    (durable?.checkpointAccess ?? durable?.store?.checkpointAccess) === 'postgres-async@1';
  const protectedAsync = protectedMode && asyncCheckpoint;
  if (
    typeof documentProtection !== 'boolean' ||
    (!protectedMode && durable?.store.schemaVersion === 4)
  )
    throw failure('DOCUMENT_PROFILE_REQUIRED');
  let protection: { authority: Authority; store: Store } | undefined;
  if (protectedMode) {
    if (
      !durable ||
      durable.store.schemaVersion !== 4 ||
      gateway.mode !== 'fixture' ||
      plugins ||
      hooks ||
      extensions.length ||
      workingInput ||
      pdfInput !== undefined ||
      ordinaryResponse ||
      submitting ||
      hostSignal !== undefined ||
      durable.parentRunId ||
      !requireReport ||
      !publication
    )
      throw failure('PROTECTED_EXECUTION_UNSUPPORTED');
    const adapters = durable.bindings.adapters;
    if (
      adapters.length !== 2 ||
      !adapters.some(
        (a) => a.id === 'document-revocation' && a.version === DOCUMENT_REVOCATION_PROFILE
      ) ||
      !adapters.some((a) => canonical(a) === canonical(PUBLICATION_BINDING))
    )
      throw failure('PROTECTED_BINDINGS_MISMATCH');
    allowedTools ??= ['search_pages', 'read_page', 'read_result', 'create_csv', 'save_report'];
    allowedDocuments ??= ['atlas-a', 'atlas-b'];
    if (
      canonical(allowedTools) !==
      canonical(['search_pages', 'read_page', 'read_result', 'create_csv', 'save_report'])
    )
      throw failure('PROTECTED_TOOL_SCOPE');
    const store = durable.store;
    if (
      protectedAsync &&
      !(
        [
          'documentAuthorityAsync',
          'consumeProtectedSourceAsync',
          'protectedDependenciesAsync',
          'protectedOutputAsync',
          'verifyProtectedQueryResultAsync'
        ] as const
      ).every((name) => typeof store[name] === 'function')
    )
      throw failure('ASYNC_CHECKPOINT_UNAVAILABLE');
    protection = {
      authority: protectedAsync ? await store.documentAuthorityAsync() : store.documentAuthority(),
      store
    };
  }
  function protectionFor(saved: ProtectedRun) {
    if (!protection) return undefined;
    const { authority } = protection;
    if (
      saved.parentRunId !== null ||
      saved.rootId !== saved.runId ||
      canonical(saved.definition.config.documentProtection) !==
        canonical({ authorityId: authority.authorityId, libraryId: authority.libraryId })
    )
      throw failure('PROTECTED_BINDINGS_MISMATCH');
    return {
      profile: DOCUMENT_REVOCATION_PROFILE,
      authorityId: authority.authorityId,
      libraryId: authority.libraryId,
      rootId: saved.rootId,
      runId: saved.runId
    };
  }
  function protectedAccess(saved: ProtectedRun, claim?: Claim) {
    if (!protection) return undefined;
    const { store } = protection;
    const runId = saved.runId,
      pending =
        saved.snapshot.phase === 'tool-dispatched' &&
        saved.snapshot.proposal?.calls?.[saved.snapshot.cursor]?.name === 'save_report';
    return {
      protection: protectionFor(saved),
      pendingSave: pending,
      consume: (source: unknown, ref: unknown) =>
        protectedAsync
          ? store.consumeProtectedSourceAsync(runId, source, ref)
          : store.consumeProtectedSource(runId, source, ref),
      dependencies: () =>
        protectedAsync
          ? store.protectedDependenciesAsync(runId)
          : store.protectedDependencies(runId),
      output: () =>
        protectedAsync ? store.protectedOutputAsync(runId) : store.protectedOutput(runId),
      verifyQuery: (call: unknown, value: unknown) =>
        protectedAsync
          ? store.verifyProtectedQueryResultAsync(runId, call, value)
          : store.verifyProtectedQueryResult(runId, call, value),
      ...(claim
        ? {
            bind: (source: unknown, ref: unknown) =>
              protectedAsync
                ? claim.bindProtectedSourceAsync(source, ref)
                : claim.bindProtectedSource(source, ref),
            register: (proof: unknown) =>
              protectedAsync
                ? claim.registerProtectedOutputAsync(proof)
                : claim.registerProtectedOutput(proof),
            query: (callId: string, query: string, documents: readonly string[]) =>
              protectedAsync
                ? claim.queryProtectedPagesAsync(callId, query, documents)
                : claim.queryProtectedPages(callId, query, documents)
          }
        : {})
    };
  }
  const { ownerClarification, multiResponse, dailyBudget, meteredControl } =
    validateExecutionProfile({
      ordinaryResponse,
      interaction,
      publication,
      documentProtection,
      documentCatalog,
      pdfInput,
      gateway,
      durable,
      plugins,
      hooks,
      extensions,
      workingInput,
      submitting,
      hostSignal,
      allowedTools,
      requireReport,
      scheduleOperation,
      budget,
      researchControl,
      dailyBriefBudget,
      chartPromptRevision,
      reasoningEffort,
      researchProfile
    });
  return {
    question,
    gateway,
    outputRoot,
    requireReport,
    reportDelivery,
    signal,
    hostSignal,
    extensions,
    hooks,
    plugins,
    rootBudget,
    allowedTools,
    allowedDocuments,
    taskId,
    contextBytes,
    contextWorkingSetBytes,
    workingInput,
    durable,
    publication,
    pdfInput,
    taskTime,
    ordinaryResponse,
    documentCatalog,
    interaction,
    hostProjection,
    knowledgeQueryEffects,
    researchProfile,
    reasoningEffort,
    observeToolResult,
    chartPromptRevision,
    researchControl,
    dailyBriefBudget,
    directResponses,
    toolMenu,
    ownerClarification,
    multiResponse,
    dailyBudget,
    meteredControl,
    budget,
    protectedMode,
    asyncCheckpoint,
    authority: protection?.authority,
    protectionFor,
    protectedAccess
  };
}

export type Prepared = Awaited<ReturnType<typeof prepareRuntime>>;

export function validateWorker({ durable, hostSignal }: Prepared, submitting: boolean): void {
  // Worker reuses the original durable Host/working-input lifecycle. Trusted plugin
  // Nested Child ownership remains a separate contract; submit never activates plugins.
  if ((submitting || hostSignal !== undefined) && (!durable || durable.parentRunId))
    throw failure('UNSUPPORTED_WORKER_CONFIGURATION');
  if (
    hostSignal !== undefined &&
    (typeof hostSignal?.aborted !== 'boolean' ||
      typeof hostSignal.addEventListener !== 'function' ||
      typeof hostSignal.removeEventListener !== 'function')
  )
    throw failure('INVALID_HOST_SIGNAL');
  if (submitting && typeof durable?.runId !== 'string') throw failure('SUBMISSION_ID_REQUIRED');
  if (submitting && durable?.rootId !== undefined && durable.rootId !== durable.runId)
    throw failure('ROOT_SCOPE_MISMATCH');
  // Refuse an unsupported persisted Host protocol before plugin activation or
  // claiming execution. Session/Artifact reads remain separate from resumption.
  if (durable && typeof durable.store.validateCheckpoint !== 'function')
    throw failure('SESSION_CONTRACT_UNSUPPORTED');
}

export function encodedPressure({ workingInput, durable, gateway }: Prepared): boolean {
  const encodedCompaction = workingInput?.compaction?.pressureMode === 'encoded-request@1';
  if (
    workingInput?.compaction?.pressureMode !== undefined &&
    (!encodedCompaction ||
      workingInput.compaction.mode !== 'gateway' ||
      !durable ||
      durable.parentRunId)
  )
    throw failure('INVALID_COMPACTION_PRESSURE_PROFILE');
  if (
    encodedCompaction &&
    workingInput.compaction.encodedMaxBytes !== undefined &&
    gateway.inputBudget &&
    workingInput.compaction.encodedMaxBytes !== gateway.inputBudget.maxBytes
  )
    throw failure('INVALID_COMPACTION_PRESSURE_MEASUREMENT');

  return encodedCompaction;
}

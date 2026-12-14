import type { FileHandle } from 'node:fs/promises';
import type { ContextProjectionOptions } from './context.mts';
import type { CompactionFrontier, CompactionOptions } from './compaction.mts';
import type { RuntimeToolCall } from './proposal.mts';
import type {
  createModelReservationAuthority,
  verifyRecoveredCorrectionHistory
} from './recovery-proof.mts';
import type { runtimeConfiguration } from './definition.mts';

export type Usage = { model: number; tool: number };
export type Budget = {
  readonly rootId: string;
  claim(kind: 'model' | 'tool'): unknown;
  snapshot(): Usage;
};
export type Reservation = ReturnType<ReturnType<typeof createModelReservationAuthority>['mint']>;
type Reserved = Parameters<ReturnType<typeof createModelReservationAuthority>['mint']>[0];
export type Tool = { name: string };
export type Call = RuntimeToolCall & { readonly arguments: Readonly<Record<string, unknown>> };
type ProposalInfo = { usage?: unknown; openAIReasoning?: unknown };
export type Proposal = ProposalInfo &
  ({ kind: 'calls'; calls: readonly Call[] } | { kind: 'final'; text: string; calls?: never });
type Delivered = { receipt: object; content: { text: string } };
export type Result = {
  callId: string;
  status: string;
  dispatched?: boolean;
  error?: unknown;
  durationMs?: number;
  effective?: { name: string };
  original?: unknown;
  hookErrors?: readonly unknown[];
  validation?: { schemaVersion?: string; code?: string; resultRef?: unknown; ownerCallId?: string };
  value?: {
    artifactId?: unknown;
    resultRef?: unknown;
    mcp?: {
      serverName: string;
      protocolVersion: string;
      protocolRequestId: string | number;
      modelCallId: string;
    };
  };
  partialPaths?: string[];
  artifactEffects?: unknown;
  memoryEffect?: unknown;
  deliveryAssessment?: unknown;
};
export type Message = {
  content?: unknown;
  calls?: readonly Call[];
  openAIReasoning?: unknown;
} & (
  | { role: 'tool'; callId: string; result: Result }
  | { role: 'user' | 'assistant' | 'system'; callId?: never; result?: never }
);
// The driver consumes decisions and projections, not a concrete product module.
export type MeteredPolicy = Readonly<{
  FINANCIAL_CHART_VIEW_LIMIT: number;
  DAILY_SEARCH_MAX: number;
  omitsToolDebit(active: boolean, proposed: string, effective: string): boolean;
  complexFiling(question: string): boolean;
  evidenceUsage(messages: readonly Message[]): { calls: number };
  closeFilingAcquisition(input: {
    filing: boolean;
    originalsRead: number;
    acquisitionCalls: number;
    slots: number;
    modelLimit: number;
  }): boolean;
  savedChartCount(messages: readonly Message[]): number;
  canOfferFilingChartComposition(question: string, messages: readonly Message[]): boolean;
  repeatedInvalidChartInput(messages: readonly Message[]): boolean;
  dailySearchCount(messages: readonly Message[]): number;
  dailyBriefTurn(allowance: {
    searches: number;
    remainingTools: number;
    slots: number;
  }): 'deliver' | 'close-search' | 'recommend-close' | null;
  filingPdfEvidence(
    question: string,
    messages: readonly Message[]
  ): readonly { sourceRef: string }[];
  isDailySearchTool(name: string): boolean;
  evidenceMilestone(
    messages: readonly Message[],
    budget: { maxRounds: number; maxTools: number }
  ): number;
  evidenceAdvisory(level: number): string | null;
  finalizeFilingAnswer(input: {
    text: string;
    question: string;
    messages: readonly Message[];
  }): Promise<
    { text: string; degraded?: never } | { text: string; degraded: true; excerptCount: number }
  >;
}>;
type Outcome = {
  runId: string;
  rootId: string;
  directory: string;
  status: string;
  code: string | null;
  publication?: object;
};
type Dispatch = { callId: string; name: string; effective: Call; originalName?: string };
export type State = {
  schemaVersion: 'runtime-checkpoint@1';
  phase: string;
  messages: Message[];
  usedIds: string[];
  rounds: number;
  toolsDispatched: number;
  proposal: Proposal | null;
  cursor: number;
  result: Result | null;
  host: { receipt?: unknown } | null;
  working: {
    schemaVersion: 'working-input@1';
    messages: History;
    noteRef?: string | null;
    hash: string;
  } | null;
  gatewayOutcome: 'settled' | 'unknown';
  answer: string;
  status: string;
  code: string | null;
  unknownEffects: unknown[];
  partialEffects: unknown[];
  hookErrors: unknown[];
  responseQuestion?: unknown;
  outcome?: Outcome;
  publication?: object;
  logSequence?: number;
  controlObservations?: { owner: string; runId: string; code: string; status: 'unconfirmed' }[];
  inFlight?: Dispatch | null;
  purpose?: 'compaction';
  failureCode?: string | null;
  corrections?: number;
  filingCompositionRound?: number;
  openAISelected?: boolean;
  evidenceAdvisoryDelivered?: number;
  compactionState?: {
    frontier: CompactionFrontier | null;
    summaryAttempts: number;
    noGainHash?: string | null;
  };
  summaryRequest?: { schemaVersion: string; messages: History; hash: string };
};
type RunDefinition = {
  question: string;
  grantId: string;
  bindings: unknown;
  limits: { maxRounds: number; maxTools: number; timeoutMs: number };
  rootLimits: Usage;
  deadlineAt: number;
  config: ReturnType<typeof runtimeConfiguration>;
};
export type Saved = {
  runId: string;
  rootId: string;
  parentRunId: string | null;
  directory: string;
  fence: number;
  owner: string | null;
  leaseUntil: number;
  status: string;
  rootStatus: string;
  rootUsage: Usage;
  definition: RunDefinition;
  snapshot: State;
};
type Published = { receipt: object; idempotent: boolean };
type PublishedProof = { kind: 'same-fence-initial-publication-committed'; receipt: object } | null;
type FinishedProof = { kind: 'same-fence-finish-committed'; status: string } | null;
type ReservedRun = Saved & Reserved;
type CheckpointWriter = {
  bindProtectedSource(source: unknown, ref: unknown): unknown;
  registerProtectedOutput(proof: unknown): unknown;
  queryProtectedPages(callId: string, query: string, documents: readonly string[]): unknown;
  read(): Saved;
  renew(): unknown;
  release(): boolean;
  finish(state: State): unknown;
  checkpoint(state: State): unknown;
  reserve(kind: 'model' | 'tool', state: State): ReservedRun;
  dispatchUnmeteredTool(state: State): unknown;
  askResponse(state: State): Saved;
  adoptResponse(state: State): Saved | null;
  rejectProposalGroup(state: State): Saved;
  publish(prepared: unknown): Published;
  confirmInitialPublication(prepared: unknown): PublishedProof;
  confirmTerminalFinish(state: State): FinishedProof;
};
export type NativePort<Methods> = {
  [Name in keyof Methods & string as `${Name}Async`]: Methods[Name] extends (
    ...args: infer Args
  ) => infer R
    ? (...args: Args) => Promise<R>
    : never;
};
export type Claim = CheckpointWriter &
  NativePort<CheckpointWriter> & {
    readonly rootBudget: Budget;
    readonly rootId: string;
    readonly owner: string;
    readonly fence: number;
  };
export type PriorSchedule = {
  runId: string | null;
  envelope: { schedule: unknown };
  state: string;
  reference: { schemaVersion: string; scheduleId: string; confirmationHash: string };
  materializedNow?: boolean;
};
type ScheduledInput = {
  definition: Omit<RunDefinition, 'deadlineAt'> & { deadlineAt?: number };
  snapshot: State;
};
type StoreMethods = {
  inspect(runId: string): Saved;
  create(input: {
    runId: string;
    directory: string;
    definition: RunDefinition;
    snapshot: State;
  }): Saved;
  claim(runId: string, owner: string): Claim;
  inspectSchedule(reference: unknown): PriorSchedule;
  confirmSchedule(input: ScheduledInput & { schedule: unknown }): PriorSchedule;
  materializeSchedule(
    input: ScheduledInput & { reference: unknown; reportFresh: boolean; directory?: string }
  ): PriorSchedule;
  confirmPublication(receipt: object): Delivered;
  responseHistory(runId: string): readonly unknown[];
  confirmResponse(runId: string, call: Call, result: Result): unknown;
  cancel(runId: string): unknown;
};
export type SessionPort = StoreMethods &
  NativePort<StoreMethods> & {
    readonly leaseMs: number;
    readonly checkpointAccess?: string;
    claimFreshScheduleAsync?(runId: string, owner: string): Promise<Claim>;
    claimScheduledWorkAsync?(runId: string, owner: string): Promise<Claim>;
    inspectWorkerCompletionAsync?(
      runId: string,
      readPublication: boolean
    ): Promise<{ run: Saved; publication: object | null }>;
    publication(runId: string): Delivered | null;
    responseStatus(runId: string): unknown;
  };
export type EventData = Record<string, unknown>;
export type DurableEvents = {
  grantId: string;
  owner?: string;
  parentClaim?: unknown;
  onClaim?(event: Pick<Claim, 'rootId' | 'owner' | 'fence'> & { runId: string }): unknown;
  onCheckpoint?(event: EventData): unknown;
  onPublication?(event: EventData): unknown;
};
export type History = ContextProjectionOptions['messages'];
export type SummaryInput = Parameters<NonNullable<CompactionOptions['reserveSummary']>>[0];
export type MemoryRef = Parameters<NonNullable<CompactionOptions['lookupMemoryState']>>[0];
export type MemoryLookup = NonNullable<CompactionOptions['lookupMemoryState']>;
export type Gateway = {
  readonly mode: string;
  readonly admission?: string;
  readonly inputBudget?: {
    maxBytes: number;
    measure(input: { messages: unknown; tools: unknown; finalOnly?: boolean }): number;
  };
  readonly directResponsesGateway?: Gateway;
  readonly directResponses?: boolean;
  readonly protectedFinalAlternate?: boolean;
  readonly fallbackReason?: string;
  next(input: {
    messages: History;
    tools: readonly Tool[];
    signal: AbortSignal;
    reservation?: unknown;
    finalOnly?: boolean;
  }): Promise<Proposal>;
  bindRun?(owner: unknown): Gateway;
  bindRunAsync?(owner: unknown): Promise<Gateway>;
  selectGeminiBeforeDispatch?(
    signal: AbortSignal
  ): Promise<{ gateway: Gateway; model: string } | null>;
  shouldUseDirect?(signal: AbortSignal): Promise<boolean>;
  takeModelFallback?(error: unknown, reservation: Reservation): Gateway | null;
};
export type Hooks = { observe(phase: string, context: EventData): Promise<unknown[]> };
export type ProcessLog = FileHandle;
export type CorrectionAuthority = Parameters<typeof verifyRecoveredCorrectionHistory>[1];
type AsyncGroupCheck = (
  ...args: Parameters<CorrectionAuthority['verifyGroupRejections']>
) => Promise<boolean>;
type GroupRefusal = (Result & { validation: { ownerCallId: string } })[] | null;
export type Host = Pick<CorrectionAuthority, 'verifyGroupRejections'> & {
  readonly nativeSerialChildProofs?: boolean;
  verifyGroupRejectionsAsync?: AsyncGroupCheck;
  rejectProposalGroupAsync?(calls: readonly Call[]): Promise<GroupRefusal>;
  correctionEligible(
    ...args: Parameters<CorrectionAuthority['correctionEligible']>
  ): boolean | Promise<boolean>;
  definitions: Tool[];
  receipt: object | null;
  snapshot(): NonNullable<State['host']>;
  verifyResult(call: Call | undefined, result: Result): Promise<unknown>;
  verifyWorkingInput(working: NonNullable<State['working']>, messages: Message[]): Promise<unknown>;
  reconcile(call: Call, input: EventData): Promise<Result | null>;
  answerCandidate(
    call: Call | undefined,
    result: Result
  ): Promise<{ text: string; assessment: unknown } | null>;
  rejectProposalGroup(calls: readonly Call[]): GroupRefusal;
  execute(
    call: Call,
    options: {
      signal: AbortSignal;
      onDispatch(event: { original: Call; effective: Call }): Promise<void>;
    }
  ): Promise<Result>;
  ownerWebUrlRefusalProved(call: Call, result: Result): boolean;
  getSources(): Promise<unknown[]>;
  getResultRefs(): Promise<unknown[]>;
  resolveSource: CompactionOptions['lookupSource'];
  lookupContextSource: CompactionOptions['lookupSource'];
  projectOwnedCall: CompactionOptions['projectOwnedCall'];
  projectOwnedResult: CompactionOptions['projectOwnedResult'];
  canCompactHistory: CompactionOptions['canCompactHistory'];
  persistWorkingNote: CompactionOptions['saveNote'];
  readWorkingNote: CompactionOptions['readNote'];
  close(): Promise<void>;
};
export type HostFactory = (options: {
  directory: string;
  hostProjection?: string;
  projectionOwner?: { runId: string; rootId: string };
  confirmDerivedConsumption?: (record: { call: Call; value: unknown }) => Promise<boolean>;
  answerDelivery: boolean;
  runIdentity?: { runId: string; grantId: string };
  documentCatalog?: unknown;
  pdfInput?: unknown;
  ordinaryResponse?: { confirm(call: Call, result: Result): unknown };
  extensions: readonly Tool[];
  hooks?: Hooks;
  allowedTools?: readonly string[];
  allowedDocuments?: readonly string[];
  enableNotes: boolean;
  restore?: State['host'];
  readOnly?: boolean;
  documentAccess?: unknown;
  canOfferReferenceCorrection?: () => Promise<boolean>;
}) => Promise<Host>;

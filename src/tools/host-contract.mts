import type { RuntimeToolCall } from '../runtime/proposal.mts';
import type {
  DerivedResult,
  ResultReferenceBasis,
  SourceDescriptor
} from '../artifacts/result-contract.mts';

export type Fields = Record<string, unknown>;
export type MaybePromise<T> = T | PromiseLike<T>;
export type DispatchContext = { callId: string; signal?: AbortSignal };
export type Invocation = { original: RuntimeToolCall; effective: RuntimeToolCall };
export type ExecutionOptions = {
  signal?: AbortSignal;
  onDispatch?: (calls: Invocation) => void | PromiseLike<unknown>;
};
export type Correction = Fields & {
  schemaVersion: string;
  code: string;
  repairable: boolean;
  requestHash: string;
};
export type HostVerdict =
  | { status: 'succeeded'; dispatched: true; callId: string; value: unknown }
  | {
      status: 'failed';
      dispatched: true;
      callId: string;
      error: string;
      partialPaths: readonly string[];
      artifactEffects?: unknown;
      memoryEffect?: unknown;
    }
  | {
      status: 'rejected';
      dispatched: false;
      callId: string | null;
      error: string;
      validation?: Correction;
      deliveryAssessment?: unknown;
    };
export type ToolResult = HostVerdict &
  Partial<Invocation> & {
    durationMs: number;
    requestHash?: string;
    hookErrors?: readonly unknown[];
  };
export type ToolBinding = {
  description: string;
  parameters: object;
  sourceResult?: boolean;
  sourceResults?: boolean;
  methodResult?: boolean;
  artifactEffects?: boolean;
  memoryEffect?: boolean;
  historyCompaction?: 'read-only@1';
  recoveryVersion?: string;
  validate(input: unknown): unknown;
  execute(args: object, context: DispatchContext): unknown;
  reconcile?(args: object, context: DispatchContext): unknown;
  verifyResult?(value: unknown, context: { call: RuntimeToolCall }): unknown;
};
export type ToolExtension = ToolBinding & { name: string };
export type ToolHooks = {
  before(call: RuntimeToolCall, options: { signal?: AbortSignal }): MaybePromise<Invocation>;
  observe(
    phase: 'after' | 'failure',
    event: { callId: string | null; result: ToolResult },
    options: { signal?: AbortSignal }
  ): MaybePromise<readonly unknown[]>;
};
export type CatalogItem = {
  id: string;
  name: string;
  version: string;
  pages: readonly string[];
  web?: { originalSha256: string; originalBytes: number };
  originalBase64?: string;
};
export type Source = Fields & {
  sourceId: string;
  documentId: string;
  text: string;
  web?: { originalSha256: string; originalBytes: number };
  pdf?: {
    originalArtifactId: string;
    originalSha256: string;
    originalBytes: number;
    cell?: Fields;
  };
};
export type Receipt = {
  operationId: string;
  artifactId: string;
  revisionId: string;
  sha256: string;
  bytes: number;
  mediaType: string;
  fileId: string;
  path: string;
  attachmentIds: readonly string[];
};
export type Method = Record<'id' | 'name' | 'version' | 'text' | 'sha256', string>;
export type SourceAccess = {
  protection: unknown;
  pendingSave?: boolean;
  consume(value: Source, ref: string): Source;
  dependencies(): readonly { resultRef: string }[];
  output(): { reportReceipt: unknown } | null | undefined;
  verifyQuery(call: RuntimeToolCall, value: unknown): unknown;
  bind?(value: Source, ref: string): unknown;
  query?(callId: string, query: string, documents: readonly CatalogItem[]): unknown;
  register?(proof: unknown): unknown;
};
export type HostSnapshot = {
  schemaVersion: 'tool-host@2' | 'tool-host-protected@1';
  protection?: unknown;
  definitionsHash: string;
  historyCompaction?: { version: 'history-compaction@1'; sha256: string };
  results: readonly ResultReferenceBasis[];
  methods: readonly Method[];
  saveAttempted: boolean;
  receipt: Receipt | null;
};
export type ProjectionOwner = { runId: string; rootId: string };
export type ToolHostOptions = {
  directory: string;
  extensions?: readonly ToolExtension[];
  hooks?: ToolHooks;
  allowedTools?: readonly string[];
  allowedDocuments?: readonly string[];
  enableNotes?: boolean;
  restore?: HostSnapshot;
  pdfInput?: { snapshot?: { schemaVersion?: string }; [key: string]: unknown };
  ordinaryResponse?: { confirm(call: RuntimeToolCall, result: unknown): unknown };
  readOnly?: boolean;
  documentAccess?: SourceAccess;
  documentCatalog?: unknown;
  runIdentity?: { runId: string; grantId: string };
  canOfferReferenceCorrection?: () => MaybePromise<boolean>;
  answerDelivery?: boolean;
  hostProjection?: 'host-results@1' | 'host-results@2' | 'host-results@3';
  projectionOwner?: ProjectionOwner;
  confirmDerivedConsumption?: (record: DerivedResult) => MaybePromise<boolean>;
};

// Only views for reading candidates during verification. A shape alone does not
// authorize dispatch, consumption, or replay; Host validates the persisted proof.
export type ReplayResult = {
  callId?: unknown;
  status?: unknown;
  dispatched?: unknown;
  durationMs?: unknown;
  original?: RuntimeToolCall;
  effective?: RuntimeToolCall;
  error?: unknown;
  validation?: {
    schemaVersion?: unknown;
    code?: unknown;
    repairable?: unknown;
    requestHash?: unknown;
    resultRef?: unknown;
    basis?: unknown;
  };
  deliveryAssessment?: unknown;
  value?: unknown;
  requestHash?: unknown;
};
export type ReplayMessage = {
  role: 'user' | 'assistant' | 'tool' | 'system';
  calls?: (RuntimeToolCall & { arguments: Fields })[];
  callId?: string;
  result?: ReplayResult;
};
export type WorkingInput = { messages: readonly ReplayMessage[]; noteRef?: string };
export type ResultIndexEntry = Exclude<ResultReferenceBasis, { kind: 'source' }> | SourceDescriptor;

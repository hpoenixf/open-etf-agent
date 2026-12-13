import type { Definition, RunRoot } from './definition.mts';
import type { RunRow, SessionRowView } from './row-view.mts';
import type { Effect, EffectResult, SyncRows, AsyncTransaction } from './row-effects.mts';
import type { PostgresBinding } from '../postgres/owner-scope.mts';
import type { localRows } from '../local-runtime-rows.mjs';

export type Statements<T> = Generator<Effect, T, EffectResult>;
export type ControlStatements = Generator<
  Effect | ['view', RunRow] | ['initialize', string],
  ControlFact | null,
  EffectResult | State
>;
export type Metadata = {
  dialect: string;
  profileVersion: number;
  hasTable: (name: string) => boolean;
};
export type LocalRows = ReturnType<typeof localRows>;
export interface Database extends SyncRows, Metadata {
  row(
    sql: 'SELECT * FROM roots WHERE root_id=$1',
    id: string
  ): (RunRoot & Record<string, unknown>) | undefined;
  row(
    sql: 'SELECT * FROM ordinary_responses WHERE run_id=$1',
    id: string
  ): InteractionRow | undefined;
  row(
    sql: 'SELECT * FROM protected_query_facts WHERE run_id=$1 AND call_id=$2',
    ...params: string[]
  ): QueryRow | undefined;
  row(
    sql:
      | 'SELECT COUNT(*) AS n FROM protected_query_facts WHERE run_id=$1'
      | 'SELECT COUNT(*) AS n FROM protected_dependencies WHERE run_id=$1',
    ...params: string[]
  ): { n: number };
  row(
    sql: 'SELECT fact FROM protected_dependencies WHERE run_id=$1 AND result_ref=$2',
    ...params: string[]
  ): { fact: string } | undefined;
  row(sql: string, ...params: unknown[]): Record<string, unknown> | undefined;
  rows(
    sql: 'SELECT * FROM human_interactions WHERE run_id=$1 ORDER BY ordinal',
    id: string
  ): InteractionRow[];
  rows(
    sql:
      | 'SELECT * FROM runs WHERE parent_run_id=$1'
      | 'SELECT * FROM runs WHERE parent_run_id=$1 ORDER BY created_at,run_id',
    parentId: string
  ): (RunRow & Record<string, unknown>)[];
  rows(sql: string, ...params: unknown[]): Record<string, unknown>[];
  exec?(sql: string): undefined;
  transaction?: Transaction;
  close(): void;
  consistentRead?: Transaction;
}
export type Transaction = <T>(operation: () => T) => T;
export type AuthorityRow = { singleton: number; fact: string };
export type InteractionRow = {
  ordinal: number;
  fact: string;
  question_id: string;
  response_id: string | null;
};
type QueryResult<R> = Promise<{ rows: (R & Record<string, unknown>)[]; rowCount: number | null }>;
export interface Tx extends AsyncTransaction {
  query(sql: 'SELECT * FROM document_authority'): QueryResult<AuthorityRow>;
  query(sql: 'SELECT * FROM roots WHERE root_id=$1', params: [string]): QueryResult<RunRoot>;
  query(
    sql:
      | 'SELECT * FROM runs WHERE run_id=$1'
      | 'SELECT * FROM runs WHERE parent_run_id=$1 ORDER BY created_at,run_id LIMIT 65'
      | `UPDATE runs SET ${string} RETURNING *`,
    params: unknown[]
  ): QueryResult<RunRow>;
  query(
    sql:
      | 'SELECT * FROM ordinary_responses WHERE run_id=$1'
      | 'SELECT * FROM human_interactions WHERE run_id=$1 ORDER BY ordinal',
    params: [string]
  ): QueryResult<InteractionRow>;
  query(sql: string, params?: unknown[]): QueryResult<Record<string, unknown>>;
}
export type Ticket = {
  runId: string;
  rootId: string;
  fence: number;
  owner: string;
  round: number;
  inputHash: string;
  modelOrdinal: number;
};
export type TerminalProof = {
  runId: string;
  rootId: string;
  fence: number;
  modelOrdinal: number;
  snapshotSha256: string;
  status: string;
  rootStatus: string;
  leaseUntil: number;
  gatewayOutcome: string;
};
export type Dispatch<T> = (tx: Tx, state: State, tables: readonly string[]) => T;
export type Settlement<T> = (tx: Tx, proof: TerminalProof | null, tables: readonly string[]) => T;
export type SettlementMode = 'terminal' | 'expired' | 'active';
export type ControlKind = 'revoke' | 'continuation-handoff';
export type ControlOptions = {
  controlId: string;
  expectedDefinitionHash: string;
  expectedCheckpointHash: string;
  targetRunId?: string;
};
export type ControlFact = {
  schemaVersion: string;
  kind: ControlKind;
  runId: string;
  rootId: string;
  controlId: string;
  targetRunId: string | null;
  definitionHash: string;
  sourceCheckpointHash: string;
  terminalCheckpointHash: string;
  terminalStatus: string;
  rootUsage: { model: number; tool: number };
  createdAt: number;
};
export type Claim = { runId: string; owner: string; fence: number; rootId?: string };
export type ChildInput = { call: Call; childRunId: string; value: Record<string, unknown> };
export type ChildFact = ChildInput & {
  schemaVersion: string;
  parentRunId: string;
  rootId: string;
  callId: string;
  requestHash: string;
  parentDefinitionHash: string;
  childDefinitionHash: string;
  valueHash: string;
  createdAt: number;
};
export type ScheduleReference = {
  schemaVersion: string;
  scheduleId: string;
  confirmationHash: string;
};
export type Schedule = { scheduleId: string; scheduledInstant: string; maxLatenessMs: number };
export type Confirmation = { schedule: Schedule; definition: Definition; snapshot: Checkpoint };
export type Envelope = Confirmation & { schemaVersion: string };
export type Materialization = {
  reference: ScheduleReference;
  definition: Definition;
  snapshot: Checkpoint;
  directory?: string;
  reportFresh?: boolean;
};
export type ScheduleFact = {
  reference: ScheduleReference;
  envelope: Envelope;
  runId: string;
  state: string;
  confirmedAt: number;
  materializedAt: number | null;
  materializedRunId: string | null;
  decidedAt: number | null;
};
export type ScheduleResult = {
  fact: ScheduleFact;
  extra?: { state?: string; materializedNow?: boolean };
};
export type NewRun = {
  runId?: string;
  rootId?: string;
  parentRunId?: string | null;
  parentClaim?: Claim;
  directory: string;
  definition: Definition;
  snapshot: Checkpoint;
};
export type SessionOptions = {
  directory?: string;
  clock?: () => number;
  leaseMs?: number;
  profile?: string;
  readOnly?: boolean;
  existingOnly?: boolean;
  postgres?: PostgresBinding;
};
export type Request = SessionOptions & {
  runId: string;
  reference?: ScheduleReference;
  includeParts?: boolean;
};
export type Operation =
  | { kind: 'inspect' | 'cancel' | 'control'; runId: string; reference?: ScheduleReference }
  | { kind: 'publication'; runId: string; includeParts: boolean; reference?: undefined }
  | { kind: 'response'; input: ResponseInput; reference?: undefined };
export type ResponseInput = { runId: string; questionId: string; responseId: string; text: string };
export type ResponseReceipt = {
  responseId: string;
  text: string;
  responseHash: string;
  receivedAt: number;
};
export type ResponseFact = {
  createdAt: number;
  ordinal?: number;
  rootId: string;
  questionHash: string;
  questionId: string;
  call: Call;
  receipt: ResponseReceipt | null;
  deadlineAt: number;
  adoption: { adoptedAt: number; checkpointHash: string } | null;
};
export type ResponseKey = { run_id: string; question_id: string };
export type Source = { documentId: string; resultRef: string };
export type Candidate = {
  documentId: string;
  documentVersion: string;
  documentManifestHash: string;
  page: number;
  score: number;
};
export type QueryFact = {
  schemaVersion: string;
  authorityId: string;
  libraryId: string;
  runId: string;
  callId: string;
  querySha256: string;
  limit: number;
  candidates: Candidate[];
};
export type QueryRow = { run_id: string; call_id: string; fact: string };
export type Manifest = {
  documentId: string;
  name: string;
  version: string;
  pages: { sha256: string }[];
};
export type Grant = {
  manifest: Manifest;
  manifest_hash: string;
  document_id: string;
  auth_revision: number;
  status: string;
};
export type Receipt = {
  revision: number;
  payloadHash: string;
  bindingHash: string;
  runId: string;
  rootId: string;
};
export type CommitResult = { receipt: Receipt; idempotent: boolean };
export type Plan = CommitResult & { operations?: [string, unknown[], boolean][] };
export type Published = { receipt: Receipt; content: { text: string; assessment?: unknown } };
export type Prepared = Pick<Published, 'content'> & {
  runId: string;
  rootId: string;
  payloadHash: string;
};
export type Witness = { receipt: Receipt; prepared: string; definition: string; snapshot: string };
export type Version = {
  root_id: string;
  revision: number;
  body: string;
  payload_hash: string;
  binding: string;
  binding_hash: string;
};
export type Call = {
  id: string;
  name: string;
  arguments: Record<string, unknown> & {
    query?: string;
    text?: string;
    documentId?: string;
    resultRef?: string;
  };
};
export type ToolResult = {
  callId: string;
  status?: string;
  durationMs?: number;
  error?: string;
  partialPaths?: string[];
  artifactEffects?: unknown[];
  memoryEffect?: unknown;
  value: Record<string, unknown> | null;
  validation?: {
    schemaVersion: string;
    groupHash?: string;
    callIds?: string[];
    repairable?: boolean;
    code?: string;
    ownerCallId?: string;
    ownerBinding?: unknown;
    resultRef: string;
    sourceRecordSha256: string;
    requestHash: string;
    runId: string;
    grantId: string;
    basis?: unknown;
  };
  dispatched?: boolean;
  deliveryAssessment?: unknown;
};
export type Message = { role: string; calls?: Call[]; callId?: string; result?: ToolResult };
export type Checkpoint = {
  schemaVersion: string;
  phase: string;
  status: string;
  code?: string;
  purpose?: string;
  cursor: number;
  rounds: number;
  toolsDispatched: number;
  usedIds: string[];
  messages: Message[];
  host: {
    schemaVersion: string;
    protection: unknown;
    results: { kind: string; resultRef: string; recordSha256: string }[];
    receipt: unknown;
    saveAttempted: boolean;
  } | null;
  working: { schemaVersion: string; messages: Message[]; hash: string } | null;
  summaryRequest?: { messages: Message[]; hash: string };
  proposal: { kind: string; text?: string; calls: Call[] } | null;
  result: ToolResult | null;
  gatewayOutcome?: string;
  unknownEffects: unknown[];
  partialEffects: unknown[];
  inFlight?: { callId: string; name: string; effective: Call } | null;
  corrections?: number;
  failureCode?: string | null;
  responseQuestion?: string;
  publication?: Receipt;
  answer?: string;
  cleanup?: { effectsStopped?: boolean };
  outcome?: { answer?: string; publication?: Receipt; cleanup?: { effectsStopped?: boolean } };
};
export type State = SessionRowView<Definition, Checkpoint>;
export type BudgetKind = 'model' | 'tool';

export type OutputRead = {
  kind: 'report' | 'attachment' | 'metadata' | 'revision' | 'source';
  artifactId?: string;
  revisionId?: string;
  index?: number;
};
export type ReadProof = {
  reportBytes: Buffer;
  revisionBytes: Buffer;
  attachmentBytes: Buffer[];
  output: unknown;
};

export type SourceDocument = { id: string; name: string; version: string; pages: string[] };
export type OutputFact = {
  reportDescriptor: { artifactId: string };
  attachmentDescriptors: { artifactId: string }[];
  reportReceipt: { operationId: string; attachmentIds: readonly string[] };
  revisionId: string;
};
export type PageSearch = (options: {
  query: string;
  documents: SourceDocument[];
  allowedDocuments: string[];
  limit: number;
}) => { documentId: string; score: number; page: number }[];

export type Authority = { schemaVersion: string; authorityId: string; libraryId: string };

export type Revocation = {
  documentId: string;
  status: string;
  authRevision: number;
  idempotent: boolean;
};
export type KnowledgeBudget = {
  maxQueries: number;
  reservedQueries: number;
  reservedPhysicalOperations: number;
  dispatchedPhysicalOperations: number;
  completedQueries: number;
  unsettledQueries: number;
};

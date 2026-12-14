import type {
  Statements,
  ControlStatements,
  Metadata,
  LocalRows,
  Database,
  Transaction,
  AuthorityRow,
  InteractionRow,
  Tx,
  Ticket,
  TerminalProof,
  Dispatch,
  Settlement,
  SettlementMode,
  ControlKind,
  ControlOptions,
  ControlFact,
  Claim,
  ChildInput,
  ChildFact,
  ScheduleReference,
  Schedule,
  Confirmation,
  Envelope,
  Materialization,
  ScheduleFact,
  ScheduleResult,
  NewRun,
  SessionOptions,
  Request,
  Operation,
  ResponseInput,
  ResponseReceipt,
  ResponseFact,
  ResponseKey,
  Source,
  QueryFact,
  QueryRow,
  Manifest,
  Grant,
  Receipt,
  CommitResult,
  Plan,
  Published,
  Prepared,
  Witness,
  Version,
  Call,
  ToolResult,
  Message,
  Checkpoint,
  State,
  BudgetKind,
  OutputRead,
  ReadProof,
  SourceDocument,
  OutputFact,
  PageSearch,
  Authority,
  Revocation,
  KnowledgeBudget
} from './contracts.mts';
import type { Definition, RunRoot } from './definition.mts';
import type { RunRow } from './row-view.mts';
import type { EffectResult } from './row-effects.mts';
import {
  fail,
  object,
  identifier,
  hash,
  digest,
  canonical,
  fields,
  json,
  parsed,
  MAX_CHECKPOINT_JSON
} from './codec.mts';
import {
  definitionBytes,
  checkpointBytes,
  validateRunRoot,
  hasProtectedSemantics
} from './definition.mts';
import { safeExistingDirectory } from './directory.mts';
import { requireDeclaredPostgresBinding } from '../postgres/runtime-selection.mts';
import { runSessionEffectsAsync, runSessionEffectsSync } from './row-effects.mts';
import {
  preparePostgresOwner,
  withExistingPostgresSession,
  withPostgresDispatchProof,
  withPostgresDispatchSessionTurn
} from '../postgres/async-transaction.mts';
import {
  RESEARCH_DELIVERY_SCHEMA,
  hasResearchDelivery,
  hasResearchDeliveryTable,
  readResearchDeliveryParts,
  readResearchDeliveryPartsEffects,
  appendResearchDeliveryPart,
  appendResearchDeliveryPartEffects,
  validateResearchDeliveryDatabaseEffects
} from '../research-project/delivery-parts.mts';
import { RESEARCH_CONTROL, DAILY_BRIEF_BUDGET } from '../runtime/product-contract.mts';
import { createRequire } from 'node:module';
import {
  initializeKnowledgeQueryEffects,
  knowledgeQuerySchemas,
  hasKnowledgeQueryTables,
  validateKnowledgeQueryDatabaseEffects,
  createSessionKnowledgeQueries,
  readKnowledgeQueryReceiptEffects,
  readKnowledgeQueryBudgetEffects,
  reserveKnowledgeQueryEffects,
  dispatchKnowledgeQueryEffects,
  completeKnowledgeQueryEffects
} from '../knowledge/query-session.mts';
import { verifyReportDeliveryState, publicReportAssessment } from '../artifacts/assessment.mts';
import {
  INTERACTION_PROFILE,
  validateInteractionFacts,
  interactionResult,
  interactionAdoptionHash
} from '../human/interaction.mts';
import { ORIGINAL_READ_CORRECTION } from '../runtime/run-control.mts';
import {
  SCHEDULE_PROFILE,
  prepareSchedule,
  hasScheduleComposition,
  validateScheduleReference,
  scheduleCanonical
} from '../schedule/schedule.mts';
import { searchPages } from '../memory/retrieval.mts';
import { validateProtectedHostSnapshot, validateProtectedCsvResult } from '../tools/host.mts';
import type { Dependency } from '../artifacts/store.mts';
import {
  validateProtectedOutputFact,
  validateProtectedOutputProof,
  validateProtectedSourcePayload,
  PROTECTED_OUTPUT_BYTES
} from '../artifacts/store.mts';
import {
  DOCUMENT_REVOCATION_PROFILE,
  validateDocumentManifest,
  documentManifestHash,
  bindProtectedSource,
  validateProtectedSourceBinding
} from '../artifacts/source.mts';
import { validateRuntimeCheckpoint } from '../composition/runtime.mts';
import { createCancelledCheckpointEncoder } from './checkpoint-profile.mts';
import {
  RESPONSE_PROFILE,
  hasOwnerClarification,
  hasResponseSemantics,
  validateResponseFact,
  validateResponseCall,
  responseCanonical,
  responseHash,
  responseText,
  responseId,
  responseResult,
  adoptionHash
} from '../human/response.mts';
import type { PostgresBinding } from '../postgres/owner-scope.mts';
import { bindPostgresSession } from '../postgres/owner-binding.mts';
import { randomUUID, createHash } from 'node:crypto';
import {
  PUBLICATION_BINDING,
  PUBLICATION_TEXT_MAX_BYTES,
  validatePublication,
  validatePublicationReceipt,
  committedPublicationEvent
} from '../artifacts/publication.mts';
import {
  cancelSessionRootEffects,
  cancelSessionRootSync,
  cancelSessionRunAsync,
  cancelSessionRunSync
} from './cancellation.mts';
import { readSessionRowViewAsync, readSessionRowViewSync } from './row-view.mts';
import {
  DOCUMENT_AUTHORITY_ROWS_SQL,
  validateDocumentAuthorityRows,
  validateProtectedSessionScope,
  protectedSessionArtifactScope,
  validateProtectedSessionView,
  readProtectedSessionViewAsync
} from './protected-view.mts';
import {
  RESPONSE_ROW_SQL,
  INTERACTION_ROWS_SQL,
  validateStoredResponse,
  validateStoredInteractions,
  readSessionResponseAsync
} from './response-rows.mts';

// Only an original writable Session instance can hold the terminal proof lock.
const terminalAdmissionOwners = new WeakMap<
    object,
    <T>(ticket: Ticket, operation: (proof: TerminalProof) => T) => T
  >(),
  activeAdmissionOwners = new WeakMap<
    object,
    <T>(ticket: Ticket, persistStop: () => T, expired?: boolean) => T
  >(),
  dispatchOwners = new WeakMap<
    object,
    <T>(admission: PostgresBinding, runId: string, op: Dispatch<T>) => Promise<T>
  >(),
  postgresAdmissionOwners = new WeakMap<
    object,
    <T>(
      admission: PostgresBinding,
      ticket: Ticket,
      mode: SettlementMode,
      operation: Settlement<T>
    ) => Promise<T>
  >();
export function withAdmissionDispatchOwner<T>(
  session: object,
  admission: PostgresBinding,
  runId: string,
  operation: Dispatch<T>
) {
  const check = dispatchOwners.get(session);
  if (!check || typeof operation !== 'function') fail('ADMISSION_SESSION_AUTHORITY_REQUIRED');
  return check(admission, runId, operation);
}
export function withPostgresAdmissionSettlementOwner<T>(
  session: object,
  admission: PostgresBinding,
  ticket: Ticket,
  mode: SettlementMode,
  operation: Settlement<T>
) {
  const check = postgresAdmissionOwners.get(session);
  if (
    !check ||
    typeof operation !== 'function' ||
    !['terminal', 'expired', 'active'].includes(mode)
  )
    fail('ADMISSION_SESSION_AUTHORITY_REQUIRED');
  return check(admission, ticket, mode, operation);
}
export function withTerminalAdmissionOwner<T>(
  session: object,
  ticket: Ticket,
  operation: (proof: TerminalProof) => T
) {
  const check = terminalAdmissionOwners.get(session);
  if (!check || typeof operation !== 'function')
    throw Object.assign(new Error('ADMISSION_SESSION_AUTHORITY_REQUIRED'), {
      code: 'ADMISSION_SESSION_AUTHORITY_REQUIRED'
    });
  return check(ticket, operation);
}

export function revokeActiveAdmissionOwner<T>(
  session: object,
  ticket: Ticket,
  persistStop: () => T
) {
  const revoke = activeAdmissionOwners.get(session);
  if (!revoke || typeof persistStop !== 'function')
    throw Object.assign(new Error('ADMISSION_SESSION_AUTHORITY_REQUIRED'), {
      code: 'ADMISSION_SESSION_AUTHORITY_REQUIRED'
    });
  return revoke(ticket, persistStop);
}

export function fenceExpiredAdmissionOwner<T>(
  session: object,
  ticket: Ticket,
  persistStop: () => T
) {
  const revoke = activeAdmissionOwners.get(session);
  if (!revoke || typeof persistStop !== 'function')
    throw Object.assign(new Error('ADMISSION_SESSION_AUTHORITY_REQUIRED'), {
      code: 'ADMISSION_SESSION_AUTHORITY_REQUIRED'
    });
  return revoke(ticket, persistStop, true);
}

const SCHEMA_VERSION = 2;
const MAX_PUBLICATION_JSON = 6 * PUBLICATION_TEXT_MAX_BYTES + 393216;
// This synchronous ledger validator runs for both products. Load the accounting
// table only for a persisted metered research contract, never for generic CLI work.
const requirePolicy = createRequire(import.meta.url);

const schemas = [
  `CREATE TABLE roots (root_id TEXT PRIMARY KEY, grant_id TEXT NOT NULL, model_limit INTEGER NOT NULL, tool_limit INTEGER NOT NULL, model_used INTEGER NOT NULL DEFAULT 0, tool_used INTEGER NOT NULL DEFAULT 0, deadline_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'active') STRICT`,
  `CREATE TABLE runs (run_id TEXT PRIMARY KEY, root_id TEXT NOT NULL REFERENCES roots(root_id), parent_run_id TEXT REFERENCES runs(run_id), directory TEXT NOT NULL, definition TEXT NOT NULL, snapshot TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', owner TEXT, fence INTEGER NOT NULL DEFAULT 0, lease_until INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL) STRICT`,
  `CREATE TABLE publication_versions (run_id TEXT NOT NULL REFERENCES runs(run_id), root_id TEXT NOT NULL REFERENCES roots(root_id), revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 3), body TEXT NOT NULL, payload_hash TEXT NOT NULL, binding TEXT NOT NULL, binding_hash TEXT NOT NULL, PRIMARY KEY(run_id,revision)) STRICT`,
  `CREATE TABLE publication_events (run_id TEXT PRIMARY KEY REFERENCES runs(run_id), event TEXT NOT NULL) STRICT`
];

const scheduleSchemas = [
  `CREATE TABLE schedule_definitions (schedule_id TEXT PRIMARY KEY, envelope TEXT NOT NULL, confirmation_hash TEXT NOT NULL, confirmed_at INTEGER NOT NULL) STRICT`,
  `CREATE TABLE schedule_occurrences (schedule_id TEXT PRIMARY KEY REFERENCES schedule_definitions(schedule_id), state TEXT NOT NULL, run_id TEXT UNIQUE REFERENCES runs(run_id), decided_at INTEGER, materialized_at INTEGER) STRICT`
];

// Optional owner control extension: installed only by an explicit control transaction.
// Older binaries reject the extra table instead of silently ignoring its authority.
const controlSchema = `CREATE TABLE session_control_facts (run_id TEXT PRIMARY KEY REFERENCES runs(run_id), control_id TEXT NOT NULL UNIQUE, target_run_id TEXT UNIQUE, fact TEXT NOT NULL) STRICT`;
function hasControlTable(connection: Metadata) {
  return connection.hasTable('session_control_facts');
}
function controlFactFrom(connection: Database, runId: string) {
  return runSessionEffectsSync(connection, controlFactFromEffects(connection, runId));
}
function* controlFactFromEffects(
  connection: Metadata,
  runId: string
): Statements<ControlFact | null> {
  if (!hasControlTable(connection)) return null;
  const item = (yield ['row', 'SELECT * FROM session_control_facts WHERE run_id=$1', runId]) as
    { run_id: string; fact: string; control_id: string; target_run_id: string | null } | undefined;
  if (!item) return null;
  const f = parsed<ControlFact>(item.fact, 8192);
  fields(
    f,
    [
      'schemaVersion',
      'kind',
      'runId',
      'rootId',
      'controlId',
      'targetRunId',
      'definitionHash',
      'sourceCheckpointHash',
      'terminalCheckpointHash',
      'terminalStatus',
      'rootUsage',
      'createdAt'
    ],
    [],
    'INVALID_CONTROL_FACT'
  );
  const row = (yield ['row', 'SELECT * FROM runs WHERE run_id=$1', runId]) as RunRow | undefined,
    root =
      row &&
      ((yield ['row', 'SELECT * FROM roots WHERE root_id=$1', row.root_id]) as RunRoot | undefined);
  if (
    !row ||
    !root ||
    row.parent_run_id !== null ||
    row.root_id !== runId ||
    f.schemaVersion !== 'session-control-fact@1' ||
    !['revoke', 'continuation-handoff'].includes(f.kind) ||
    f.runId !== runId ||
    f.rootId !== runId ||
    f.controlId !== item.control_id ||
    !identifier(f.controlId) ||
    f.targetRunId !== item.target_run_id ||
    !(f.kind === 'revoke'
      ? f.targetRunId === null
      : identifier(f.targetRunId) && f.targetRunId !== runId) ||
    !hash(f.definitionHash) ||
    !hash(f.sourceCheckpointHash) ||
    !hash(f.terminalCheckpointHash) ||
    !Number.isSafeInteger(f.createdAt) ||
    f.createdAt < 0 ||
    !['completed', 'failed', 'cancelled'].includes(f.terminalStatus) ||
    row.status !== f.terminalStatus ||
    root.status !== f.terminalStatus ||
    (f.kind === 'continuation-handoff' && f.terminalStatus !== 'cancelled') ||
    f.definitionHash !== digest(canonical(parsed<Definition>(row.definition, 65536))) ||
    f.terminalCheckpointHash !==
      digest(canonical(parsed<Checkpoint>(row.snapshot, MAX_CHECKPOINT_JSON))) ||
    canonical(f.rootUsage) !== canonical({ model: root.model_used, tool: root.tool_used })
  )
    fail('INVALID_CONTROL_FACT');
  return structuredClone(f);
}
// Optional immutable Child observations. Runs remain the only lifecycle state owner.
const childOperationSchema = `CREATE TABLE child_operation_receipts (parent_run_id TEXT NOT NULL REFERENCES runs(run_id), call_id TEXT NOT NULL, child_run_id TEXT NOT NULL REFERENCES runs(run_id), fact TEXT NOT NULL, PRIMARY KEY(parent_run_id,call_id)) STRICT`;
const childOperationCallId = (value: unknown) =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 200 &&
  !/[\u0000-\u001f]/.test(value);
function hasChildOperationTable(connection: Metadata) {
  return connection.hasTable('child_operation_receipts');
}
function childOperationFactFrom(connection: Database, parentRunId: string, callId: string) {
  return runSessionEffectsSync(
    connection,
    childOperationFactFromEffects(connection, parentRunId, callId)
  );
}
function* childOperationFactFromEffects(
  connection: Metadata,
  parentRunId: string,
  callId: string
): Statements<ChildFact | null> {
  if (!hasChildOperationTable(connection)) return null;
  const item = (yield [
    'row',
    'SELECT * FROM child_operation_receipts WHERE parent_run_id=$1 AND call_id=$2',
    parentRunId,
    callId
  ]) as { parent_run_id: string; call_id: string; child_run_id: string; fact: string } | undefined;
  if (!item) return null;
  const f = parsed<ChildFact>(item.fact, MAX_CHECKPOINT_JSON);
  fields(
    f,
    [
      'schemaVersion',
      'parentRunId',
      'rootId',
      'callId',
      'childRunId',
      'call',
      'requestHash',
      'parentDefinitionHash',
      'childDefinitionHash',
      'value',
      'valueHash',
      'createdAt'
    ],
    [],
    'INVALID_CHILD_OPERATION_RECEIPT'
  );
  const parent = (yield ['row', 'SELECT * FROM runs WHERE run_id=$1', parentRunId]) as
      RunRow | undefined,
    child = (yield ['row', 'SELECT * FROM runs WHERE run_id=$1', item.child_run_id]) as
      RunRow | undefined;
  if (
    !parent ||
    !child ||
    parent.parent_run_id !== null ||
    parent.root_id !== parentRunId ||
    child.parent_run_id !== parentRunId ||
    child.root_id !== parent.root_id ||
    f.schemaVersion !== 'child-operation-receipt@1' ||
    f.parentRunId !== parentRunId ||
    f.rootId !== parent.root_id ||
    f.callId !== callId ||
    f.childRunId !== item.child_run_id ||
    !Number.isSafeInteger(f.createdAt) ||
    f.createdAt < 0
  )
    fail('INVALID_CHILD_OPERATION_RECEIPT');
  fields(f.call, ['id', 'name', 'arguments'], [], 'INVALID_CHILD_OPERATION_RECEIPT');
  const calls =
    parsed<Checkpoint>(parent.snapshot, MAX_CHECKPOINT_JSON)
      .messages?.flatMap((m) => m.calls ?? [])
      .filter((c) => c.id === callId) ?? [];
  const childDefinition = parsed<Definition>(child.definition, 65536);
  if (
    !childOperationCallId(callId) ||
    f.call.id !== callId ||
    !['spawn_child', 'inspect_child', 'cancel_child'].includes(f.call.name) ||
    !object(f.call.arguments) ||
    calls.length !== 1 ||
    canonical(calls[0]) !== canonical(f.call) ||
    f.requestHash !== digest(canonical(f.call)) ||
    f.parentDefinitionHash !== digest(canonical(parsed<Definition>(parent.definition, 65536))) ||
    f.childDefinitionHash !== digest(canonical(childDefinition)) ||
    !object(f.value) ||
    f.valueHash !== digest(canonical(f.value))
  )
    fail('INVALID_CHILD_OPERATION_RECEIPT');
  if (
    f.call.name === 'spawn_child'
      ? childDefinition.config.taskId !== 'execution-' + digest(callId).slice(0, 48)
      : f.call.arguments.childRunId !== f.childRunId
  )
    fail('INVALID_CHILD_OPERATION_RECEIPT');
  json(f, MAX_CHECKPOINT_JSON);
  return structuredClone(f);
}
const interactionSchema = `CREATE TABLE human_interactions (run_id TEXT NOT NULL REFERENCES runs(run_id), ordinal INTEGER NOT NULL, question_id TEXT NOT NULL UNIQUE, response_id TEXT UNIQUE, fact TEXT NOT NULL, PRIMARY KEY(run_id,ordinal)) STRICT`;
const responseSchema = `CREATE TABLE ordinary_responses (run_id TEXT PRIMARY KEY REFERENCES runs(run_id), question_id TEXT NOT NULL UNIQUE, response_id TEXT UNIQUE, fact TEXT NOT NULL) STRICT`;

const protectedSchemas = [
  `CREATE TABLE document_authority (singleton INTEGER PRIMARY KEY CHECK(singleton=1), fact TEXT NOT NULL) STRICT`,
  `CREATE TABLE document_grants (document_id TEXT PRIMARY KEY, manifest TEXT NOT NULL, manifest_hash TEXT NOT NULL, auth_revision INTEGER NOT NULL, status TEXT NOT NULL) STRICT`,
  `CREATE TABLE protected_dependencies (run_id TEXT NOT NULL REFERENCES runs(run_id), result_ref TEXT NOT NULL, fact TEXT NOT NULL, PRIMARY KEY(run_id,result_ref)) STRICT`,
  `CREATE TABLE protected_outputs (run_id TEXT PRIMARY KEY REFERENCES runs(run_id), fact TEXT NOT NULL CHECK(json_valid(fact) AND json_extract(fact,'$.schemaVersion') IS 'protected-output@2')) STRICT`,
  `CREATE TABLE protected_query_facts (run_id TEXT NOT NULL REFERENCES runs(run_id), call_id TEXT NOT NULL, fact TEXT NOT NULL, PRIMARY KEY(run_id,call_id)) STRICT`
];
// SQLite uses short synchronous transactions. PostgreSQL is always asynchronous.
export async function openSession(options: SessionOptions) {
  const owner = await openSessionOwner(options);
  if (!owner || !('inspect' in owner) || !('close' in owner)) fail('INVALID_SESSION_STORE');
  return owner;
}

// This owner is for production paths already qualified to await every effect.
// Missing coverage fails closed; it never opens a compatibility Writer.
export function openNativePostgresSession(options: SessionOptions) {
  if (!options?.postgres) fail('POSTGRES_CONFIG');
  return openSession(options);
}

// Mutate the existing owner only; cancellation must never materialize a missing run.
type OperationResult = Awaited<ReturnType<typeof openSessionOwner>>;
type ScheduleView = Extract<OperationResult, { schedule: unknown; run: unknown }>;
export function cancelExistingPostgresSession(
  request: Request
): Promise<
  Extract<OperationResult, { reference: unknown; runId: unknown }> | import('./contracts.mts').State
>;
export function cancelExistingPostgresSession({
  directory,
  profile,
  postgres,
  runId,
  reference
}: Request) {
  if (postgres === undefined) fail('POSTGRES_CONFIG');
  if (!identifier(runId)) fail('INVALID_RUN_ID');
  return openSessionOwner(
    { directory, profile, postgres, existingOnly: true },
    { kind: 'cancel', runId, reference }
  );
}

export function receiveExistingPostgresResponse({
  directory,
  profile,
  postgres,
  input
}: SessionOptions & { input: ResponseInput }) {
  if (postgres === undefined) fail('POSTGRES_CONFIG');
  return openSessionOwner(
    { directory, profile, postgres, existingOnly: true },
    { kind: 'response', input }
  );
}

// Read the profile, schedule occurrence and run in the same MVCC snapshot.
export function inspectExistingPostgresSession(
  request: Request & { reference: ScheduleReference }
): Promise<ScheduleView>;
export function inspectExistingPostgresSession(
  request: Request & { reference?: undefined }
): Promise<{ run: import('./contracts.mts').State }>;
export function inspectExistingPostgresSession(
  request: Request
): Promise<ScheduleView | { run: import('./contracts.mts').State }>;
export function inspectExistingPostgresSession({
  directory,
  profile,
  postgres,
  runId,
  reference
}: Request) {
  if (postgres === undefined) fail('POSTGRES_CONFIG');
  if (!identifier(runId)) fail('INVALID_RUN_ID');
  return openSessionOwner(
    { directory, profile, postgres, readOnly: true, existingOnly: true },
    { kind: 'inspect', runId, reference }
  );
}

// Operator inspection reads the original Session owner and its receipt in
// one snapshot. This never admits work or materializes a scheduled run.
export function readExistingPostgresControl({ directory, profile, postgres, runId }: Request) {
  if (postgres === undefined) fail('POSTGRES_CONFIG');
  if (!identifier(runId)) fail('INVALID_RUN_ID');
  return openSessionOwner(
    { directory, profile, postgres, readOnly: true, existingOnly: true },
    { kind: 'control', runId }
  );
}

export function readExistingPostgresPublication(
  request: Request
): Promise<Extract<OperationResult, { publication: unknown; run: unknown }>>;
export function readExistingPostgresPublication({
  directory,
  profile,
  postgres,
  runId,
  includeParts = false
}: Request) {
  if (postgres === undefined) fail('POSTGRES_CONFIG');
  if (!identifier(runId)) fail('INVALID_RUN_ID');
  return openSessionOwner(
    { directory, profile, postgres, readOnly: true, existingOnly: true },
    { kind: 'publication', runId, includeParts }
  );
}

async function openSessionOwner(
  {
    directory,
    clock = Date.now,
    leaseMs = 1000,
    profile,
    readOnly = false,
    existingOnly = false,
    postgres
  }: SessionOptions = {},
  operation?: Operation | undefined
) {
  if (
    typeof readOnly !== 'boolean' ||
    typeof directory !== 'string' ||
    typeof clock !== 'function' ||
    !Number.isSafeInteger(leaseMs) ||
    leaseMs < 20 ||
    leaseMs > 30000
  )
    fail('INVALID_SESSION_OPTIONS');
  if (
    profile !== undefined &&
    profile !== 'local-knowledge-query@1' &&
    profile !== RESPONSE_PROFILE &&
    profile !== INTERACTION_PROFILE &&
    profile !== DOCUMENT_REVOCATION_PROFILE &&
    profile !== SCHEDULE_PROFILE
  )
    fail('INVALID_SESSION_PROFILE');
  let dynamicKnowledge = profile === 'local-knowledge-query@1';
  let interaction = profile === INTERACTION_PROFILE;
  let ordinary = profile === RESPONSE_PROFILE || interaction;
  const protectedProfile = profile === DOCUMENT_REVOCATION_PROFILE;
  const scheduled = profile === SCHEDULE_PROFILE;
  const encodeDefinition = (value: Definition) =>
    definitionBytes(value, ordinary, protectedProfile, interaction, dynamicKnowledge);
  const encodeCheckpoint = (value: Checkpoint, terminal = false) => {
    let checked = value;
    if (protectedProfile && value?.host?.schemaVersion === 'tool-host-protected@1') {
      validateProtectedHostSnapshot(value.host, value.host.protection);
      checked = structuredClone(value);
      checked.host = null;
      const csv = (call: Call | undefined, result: ToolResult) => {
        validateProtectedCsvResult(call, result, value.host!.protection);
        return { ...result, value: null };
      };
      if (value.result?.value?.schemaVersion === 'protected-artifact@1') {
        if (
          value.phase !== 'result-committed' &&
          !(value.phase === 'terminal' && ['failed', 'cancelled'].includes(value.status))
        )
          fail('INVALID_PROTECTED_CHECKPOINT');
        checked.result = csv(value.proposal?.calls?.[value.cursor], value.result);
      }
      const pairedCsv = new Map<string | undefined, { call: Call; message: Message }>();
      let pending: Call[] = [],
        index = 0;
      for (let i = 0; i < (value.messages?.length || 0); i++) {
        const message = value.messages[i];
        if (message.role === 'assistant') {
          pending = message.calls || [];
          index = 0;
        } else if (message.role === 'tool') {
          if (message.result?.value?.schemaVersion === 'protected-artifact@1') {
            const call = pending[index];
            if (call?.id !== message.callId || pairedCsv.has(message.callId))
              fail('INVALID_PROTECTED_CHECKPOINT');
            checked.messages[i] = { ...message, result: csv(call, message.result) };
            pairedCsv.set(message.callId, { call, message });
          }
          index++;
        }
      }
      if (value.working) {
        fields(value.working, ['schemaVersion', 'messages', 'noteRef', 'hash']);
        if (
          value.working.schemaVersion !== 'working-input@1' ||
          !Array.isArray(value.working.messages) ||
          value.working.hash !== digest(JSON.stringify(value.working.messages))
        )
          fail('INVALID_PROTECTED_CHECKPOINT');
        pending = [];
        index = 0;
        const seen = new Set();
        for (let i = 0; i < value.working.messages.length; i++) {
          const message = value.working.messages[i];
          if (message.role === 'assistant') {
            pending = message.calls || [];
            index = 0;
          } else if (message.role === 'tool') {
            if (message.result?.value?.schemaVersion === 'protected-artifact@1') {
              const call = pending[index],
                original = pairedCsv.get(message.callId);
              if (
                !original ||
                seen.has(message.callId) ||
                canonical(call) !== canonical(original.call) ||
                canonical(message) !== canonical(original.message)
              )
                fail('INVALID_PROTECTED_CHECKPOINT');
              seen.add(message.callId);
              checked.working!.messages[i] = { ...message, result: csv(call, message.result) };
            }
            index++;
          }
        }
      }
    }
    if (hasProtectedSemantics(checked)) fail('INVALID_PROTECTED_CHECKPOINT');
    return checkpointBytes(value, terminal, ordinary, interaction);
  };
  function authorityFrom(connection: Database) {
    return runSessionEffectsSync(connection, authorityFromEffects());
  }
  function* authorityFromEffects(): Statements<ReturnType<typeof validateDocumentAuthorityRows>> {
    return validateDocumentAuthorityRows(
      (yield ['rows', DOCUMENT_AUTHORITY_ROWS_SQL]) as AuthorityRow[],
      parsed
    );
  }
  function* grantFromEffects(_connection: Metadata, documentId: string): Statements<Grant> {
    const row = (yield [
      'row',
      'SELECT * FROM document_grants WHERE document_id=$1',
      documentId
    ]) as (Omit<Grant, 'manifest'> & { manifest: string }) | undefined;
    if (!row) fail('DOCUMENT_GRANT_UNAVAILABLE');
    const manifest = validateDocumentManifest(parsed(row.manifest, 4096));
    if (
      row.document_id !== manifest.documentId ||
      row.manifest_hash !== documentManifestHash(manifest) ||
      !['allowed', 'revoked'].includes(row.status) ||
      row.auth_revision !== (row.status === 'allowed' ? 1 : 2)
    )
      fail('CORRUPT_DOCUMENT_GRANT');
    return { ...row, manifest };
  }
  function queryHash(query: unknown) {
    if (typeof query !== 'string' || !query.trim() || Buffer.byteLength(query) > 512)
      fail('INVALID_PROTECTED_QUERY');
    return digest(JSON.stringify({ query, limit: 2 }));
  }
  function queryValue(fact: QueryFact) {
    return {
      candidates: fact.candidates.map(({ documentId, page, score }) => ({
        documentId,
        page,
        score
      })),
      acquired: false
    };
  }
  function* queryFactFromEffects(
    connection: Metadata,
    item: QueryRow,
    current = false
  ): Statements<QueryFact> {
    const fact = parsed<QueryFact>(item.fact, 4096);
    fields(
      fact,
      [
        'schemaVersion',
        'authorityId',
        'libraryId',
        'runId',
        'callId',
        'querySha256',
        'limit',
        'candidates'
      ],
      [],
      'INVALID_PROTECTED_QUERY_FACT'
    );
    const authority = yield* authorityFromEffects(),
      row = (yield ['row', 'SELECT * FROM runs WHERE run_id=$1', item.run_id]) as
        RunRow | undefined;
    if (!row) fail('PROTECTED_SCOPE_MISMATCH');
    const definition = parsed<Definition>(row.definition, 65536);
    if (
      fact.schemaVersion !== 'protected-query-fact@1' ||
      fact.authorityId !== authority.authorityId ||
      fact.libraryId !== authority.libraryId ||
      fact.runId !== item.run_id ||
      fact.callId !== item.call_id ||
      !identifier(fact.callId) ||
      !hash(fact.querySha256) ||
      fact.limit !== 2 ||
      !Array.isArray(fact.candidates) ||
      fact.candidates.length > 2
    )
      fail('INVALID_PROTECTED_QUERY_FACT');
    const seen = new Set();
    for (const candidate of fact.candidates) {
      fields(
        candidate,
        ['documentId', 'documentVersion', 'documentManifestHash', 'page', 'score'],
        [],
        'INVALID_PROTECTED_QUERY_FACT'
      );
      const grant = yield* grantFromEffects(connection, candidate.documentId);
      if (
        !definition.config.allowedDocuments!.includes(candidate.documentId) ||
        candidate.documentVersion !== grant.manifest.version ||
        candidate.documentManifestHash !== grant.manifest_hash ||
        !Number.isSafeInteger(candidate.page) ||
        candidate.page < 1 ||
        candidate.page > grant.manifest.pages.length ||
        !Number.isSafeInteger(candidate.score) ||
        candidate.score < 1 ||
        candidate.score > 65536
      )
        fail('INVALID_PROTECTED_QUERY_FACT');
      const id = candidate.documentId + ':' + candidate.page;
      if (seen.has(id)) fail('INVALID_PROTECTED_QUERY_FACT');
      seen.add(id);
      if (current && grant.status !== 'allowed') fail('DOCUMENT_REVOKED');
    }
    return fact;
  }
  function* validateProtectedDatabaseEffects(connection: Metadata): Statements<void> {
    const rows = (yield ['rows', DOCUMENT_AUTHORITY_ROWS_SQL]) as AuthorityRow[];
    if (!rows.length) {
      if (
        yield [
          'row',
          'SELECT 1 FROM document_grants UNION ALL SELECT 1 FROM protected_dependencies UNION ALL SELECT 1 FROM protected_outputs UNION ALL SELECT 1 FROM protected_query_facts UNION ALL SELECT 1 FROM runs'
        ]
      )
        fail('DOCUMENT_AUTHORITY_UNAVAILABLE');
      return;
    }
    const authority = validateDocumentAuthorityRows(rows, parsed),
      grants = (yield [
        'rows',
        'SELECT document_id FROM document_grants ORDER BY document_id'
      ]) as (Omit<Grant, 'manifest'> & { manifest: string })[];
    if (grants.length !== 2 || grants.map((x) => x.document_id).join(',') !== 'atlas-a,atlas-b')
      fail('CORRUPT_DOCUMENT_GRANT');
    for (const g of grants) yield* grantFromEffects(connection, g.document_id);
    for (const row of (yield ['rows', 'SELECT * FROM runs']) as RunRow[]) {
      const definition = parsed<Definition>(row.definition, 65536),
        snapshot = parsed<Checkpoint>(row.snapshot, MAX_CHECKPOINT_JSON);
      encodeDefinition(definition);
      encodeCheckpoint(snapshot, row.status !== 'active');
      validateRuntimeCheckpoint(snapshot, definition);
      validateRunRoot(
        row,
        (yield ['row', 'SELECT * FROM roots WHERE root_id=$1', row.root_id]) as RunRoot | undefined,
        definition,
        snapshot
      );
      validateProtectedSessionView(row, { definition, snapshot }, authority);
    }
    for (const item of (yield ['rows', 'SELECT * FROM protected_query_facts']) as QueryRow[])
      yield* queryFactFromEffects(connection, item);
    for (const output of (yield ['rows', 'SELECT * FROM protected_outputs']) as {
      run_id: string;
      fact: string;
    }[]) {
      const row = (yield ['row', 'SELECT * FROM runs WHERE run_id=$1', output.run_id]) as
        RunRow | undefined;
      if (!row) fail('PROTECTED_SCOPE_MISMATCH');
      validateProtectedOutputFact(parsed(output.fact, PROTECTED_OUTPUT_BYTES), {
        profile: DOCUMENT_REVOCATION_PROFILE,
        authorityId: authority.authorityId,
        libraryId: authority.libraryId,
        rootId: row.root_id,
        runId: row.run_id
      });
    }
    for (const row of (yield ['rows', 'SELECT * FROM protected_dependencies']) as {
      run_id: string;
      result_ref: string;
      fact: string;
    }[]) {
      const run = (yield ['row', 'SELECT * FROM runs WHERE run_id=$1', row.run_id]) as
        RunRow | undefined;
      if (!run) fail('PROTECTED_SCOPE_MISMATCH');
      const fact = parsed<Source>(row.fact, 4096),
        grant = yield* grantFromEffects(connection, fact.documentId);
      validateProtectedSourceBinding(fact, authority, grant.manifest);
      if (
        row.result_ref !== fact.resultRef ||
        !parsed<Definition>(run.definition, 65536).config.allowedDocuments!.includes(
          fact.documentId
        )
      )
        fail('PROTECTED_SCOPE_MISMATCH');
    }
  }
  function* scheduleFactEffects(
    _connection: Metadata,
    scheduleId: string
  ): Statements<ScheduleFact> {
    const row = (yield [
      'row',
      'SELECT * FROM schedule_definitions WHERE schedule_id=$1',
      scheduleId
    ]) as
      | { schedule_id: string; confirmation_hash: string; confirmed_at: number; envelope: string }
      | undefined;
    if (!row) fail('UNKNOWN_SCHEDULE');
    const envelope = parsed<Envelope>(row.envelope, 131072);
    fields(
      envelope,
      ['schemaVersion', 'schedule', 'definition', 'snapshot'],
      [],
      'INVALID_SCHEDULE'
    );
    if (envelope.schemaVersion !== SCHEDULE_PROFILE) fail('INVALID_SCHEDULE');
    encodeDefinition(envelope.definition);
    encodeCheckpoint(envelope.snapshot);
    validateRuntimeCheckpoint(envelope.snapshot, envelope.definition);
    const prepared = prepareSchedule(envelope.schedule, envelope.definition, envelope.snapshot);
    if (
      row.schedule_id !== prepared.reference.scheduleId ||
      row.confirmation_hash !== prepared.reference.confirmationHash ||
      !Number.isSafeInteger(row.confirmed_at) ||
      row.confirmed_at < 0 ||
      row.confirmed_at >= Date.parse(envelope.schedule.scheduledInstant)
    )
      fail('CORRUPT_SCHEDULE');
    const occurrence = (yield [
      'row',
      'SELECT * FROM schedule_occurrences WHERE schedule_id=$1',
      scheduleId
    ]) as
      | {
          state: string;
          run_id: string | null;
          decided_at: number | null;
          materialized_at: number | null;
        }
      | undefined;
    if (
      !occurrence ||
      !['confirmed', 'materialized', 'missed', 'cancelled', 'revoked'].includes(occurrence.state)
    )
      fail('CORRUPT_SCHEDULE');
    if (
      occurrence.state === 'confirmed'
        ? occurrence.decided_at !== null || occurrence.run_id !== null
        : !Number.isSafeInteger(occurrence.decided_at) || occurrence.decided_at! < row.confirmed_at
    )
      fail('CORRUPT_SCHEDULE');
    if (
      (occurrence.state === 'materialized' && occurrence.run_id === null) ||
      (occurrence.state === 'missed' && occurrence.run_id !== null)
    )
      fail('CORRUPT_SCHEDULE');
    if (
      occurrence.state === 'missed' &&
      occurrence.decided_at! <
        Date.parse(envelope.schedule.scheduledInstant) + envelope.schedule.maxLatenessMs
    )
      fail('CORRUPT_SCHEDULE');
    if (occurrence.run_id === null && occurrence.materialized_at !== null) fail('CORRUPT_SCHEDULE');
    if (occurrence.run_id !== null) {
      const due = Date.parse(envelope.schedule.scheduledInstant);
      if (
        !Number.isSafeInteger(occurrence.materialized_at) ||
        occurrence.materialized_at! < due ||
        occurrence.materialized_at! >= due + envelope.schedule.maxLatenessMs ||
        occurrence.decided_at! < occurrence.materialized_at!
      )
        fail('CORRUPT_SCHEDULE');
      if (occurrence.run_id !== prepared.runId) fail('CORRUPT_SCHEDULE');
      const run = (yield ['row', 'SELECT * FROM runs WHERE run_id=$1', occurrence.run_id]) as
        RunRow | undefined;
      if (
        !run ||
        run.parent_run_id !== null ||
        run.root_id !== run.run_id ||
        scheduleCanonical(parsed<Definition>(run.definition, 65536)) !==
          scheduleCanonical(envelope.definition)
      )
        fail('CORRUPT_SCHEDULE');
      const snapshot = parsed<Checkpoint>(run.snapshot, MAX_CHECKPOINT_JSON);
      encodeCheckpoint(snapshot, snapshot.phase === 'terminal');
      validateRuntimeCheckpoint(snapshot, envelope.definition);
      validateRunRoot(
        run,
        (yield ['row', 'SELECT * FROM roots WHERE root_id=$1', run.root_id]) as RunRoot | undefined,
        envelope.definition,
        snapshot
      );
      if (['cancelled', 'revoked'].includes(occurrence.state) && run.status === 'active')
        fail('CORRUPT_SCHEDULE');
    }
    return {
      ...prepared,
      confirmedAt: row.confirmed_at,
      state: occurrence.state,
      decidedAt: occurrence.decided_at,
      materializedRunId: occurrence.run_id,
      materializedAt: occurrence.materialized_at
    };
  }
  function* validateScheduleDatabaseEffects(connection: Metadata): Statements<void> {
    for (const row of (yield ['rows', 'SELECT schedule_id FROM schedule_definitions']) as {
      schedule_id: string;
      confirmation_hash: string;
      confirmed_at: number;
      envelope: string;
    }[])
      yield* scheduleFactEffects(connection, row.schedule_id);
    if (
      (yield [
        'row',
        'SELECT 1 FROM schedule_occurrences o LEFT JOIN schedule_definitions d ON d.schedule_id=o.schedule_id WHERE d.schedule_id IS NULL'
      ]) ||
      (yield [
        'row',
        'SELECT 1 FROM runs r LEFT JOIN schedule_occurrences o ON o.run_id=r.run_id WHERE o.run_id IS NULL'
      ]) ||
      (yield [
        'row',
        'SELECT 1 FROM roots r LEFT JOIN runs x ON x.root_id=r.root_id WHERE x.run_id IS NULL'
      ])
    )
      fail('CORRUPT_SCHEDULE');
  }
  function validateSchema(connection: LocalRows, applicationId: number) {
    const version = connection.row('PRAGMA user_version').user_version;
    const app = connection.row('PRAGMA application_id').application_id;
    const actual = connection
      .rows("SELECT sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name")
      .map((row: { sql: string }) => row.sql);
    if (
      !(scheduled
        ? version === 5
        : protectedProfile
          ? version === 4
          : dynamicKnowledge
            ? version === 7
            : [2, 3, 6, 7].includes(version)) ||
      (profile === RESPONSE_PROFILE && version !== 3) ||
      (profile === INTERACTION_PROFILE && version !== 6) ||
      app !== applicationId ||
      JSON.stringify(actual) !==
        JSON.stringify(
          [
            ...(hasResearchDeliveryTable(connection) ? [RESEARCH_DELIVERY_SCHEMA] : []),
            ...(hasKnowledgeQueryTables(connection) ? knowledgeQuerySchemas : []),
            ...(hasControlTable(connection) ? [controlSchema] : []),
            ...(hasChildOperationTable(connection) ? [childOperationSchema] : []),
            ...(version === 5
              ? [...schemas, ...scheduleSchemas]
              : version === 4
                ? [...schemas, ...protectedSchemas]
                : version === 6
                  ? [...schemas, interactionSchema]
                  : version === 3
                    ? [...schemas, responseSchema]
                    : schemas)
          ].sort()
        )
    )
      fail('UNSUPPORTED_SESSION_SCHEMA');
    validateContents(connection, version);
  }
  function validateContents(connection: LocalRows, version: number) {
    return runSessionEffectsSync(connection, validateContentsEffects(connection, version));
  }
  function* validateContentsEffects(connection: Metadata, version: number): Statements<void> {
    yield* validateKnowledgeQueryDatabaseEffects(connection) as Statements<void>;
    yield* validateResearchDeliveryDatabaseEffects(connection) as Statements<void>;
    if (hasControlTable(connection))
      for (const row of (yield ['scan', 'SELECT run_id FROM session_control_facts']) as Iterable<{
        run_id: string;
        fact: string;
        control_id: string;
        target_run_id: string | null;
      }>)
        yield* controlFactFromEffects(connection, row.run_id);
    if (hasChildOperationTable(connection))
      for (const row of (yield [
        'scan',
        'SELECT parent_run_id,call_id FROM child_operation_receipts'
      ]) as Iterable<{
        parent_run_id: string;
        call_id: string;
        child_run_id: string;
        fact: string;
      }>)
        yield* childOperationFactFromEffects(connection, row.parent_run_id, row.call_id);
    dynamicKnowledge = version === 7;
    interaction = version === 6;
    ordinary = version === 3 || interaction;
    if (protectedProfile) yield* validateProtectedDatabaseEffects(connection);
    if (scheduled) yield* validateScheduleDatabaseEffects(connection);
    // Admission (including a hot-journal isolated copy) rejects cross-profile semantics.
    for (const row of (yield ['scan', 'SELECT * FROM runs']) as Iterable<RunRow>) {
      if (dynamicKnowledge) encodeDefinition(parsed<Definition>(row.definition, 65536));
      if (!ordinary) {
        // Preserve v2's existing deferred malformed-state rejection; only the new
        // profile's semantic markers are excluded at admission.
        for (const text of [row.definition, row.snapshot]) {
          let value;
          try {
            value = JSON.parse(text);
          } catch {
            continue;
          }
          if (hasResponseSemantics(value)) fail('INVALID_ORDINARY_RESPONSE');
          if (!protectedProfile && hasProtectedSemantics(value)) fail('INVALID_PROTECTED_PROFILE');
        }
        continue;
      }
      const definition = parsed<Definition>(row.definition, 65536),
        snapshot = parsed<Checkpoint>(row.snapshot, MAX_CHECKPOINT_JSON);
      encodeDefinition(definition);
      encodeCheckpoint(snapshot, snapshot.phase === 'terminal');
      if (ordinary) {
        validateRuntimeCheckpoint(snapshot, definition);
        validateRunRoot(
          row,
          (yield ['row', 'SELECT * FROM roots WHERE root_id=$1', row.root_id]) as
            RunRoot | undefined,
          definition,
          snapshot
        );
        if (row.parent_run_id !== null || row.root_id !== row.run_id)
          fail('INVALID_ORDINARY_RESPONSE');
        const state = {
          runId: row.run_id,
          rootId: row.root_id,
          parentRunId: row.parent_run_id,
          definition,
          snapshot
        };
        if (interaction)
          validateStoredInteractions(
            (yield ['rows', INTERACTION_ROWS_SQL, row.run_id]) as InteractionRow[],
            state,
            parsed
          );
        else
          validateStoredResponse(
            (yield ['row', RESPONSE_ROW_SQL, row.run_id]) as InteractionRow | undefined,
            state,
            parsed
          );
      }
    }
    if (
      interaction &&
      (yield [
        'row',
        'SELECT 1 FROM human_interactions o LEFT JOIN runs r ON r.run_id=o.run_id WHERE r.run_id IS NULL'
      ])
    )
      fail('INVALID_HUMAN_INTERACTION');
    if (
      ordinary &&
      !interaction &&
      (yield [
        'row',
        'SELECT 1 FROM ordinary_responses o LEFT JOIN runs r ON r.run_id=o.run_id WHERE r.run_id IS NULL'
      ])
    )
      fail('INVALID_ORDINARY_RESPONSE');
  }
  let closed = false;
  function now() {
    const value = clock();
    if (!Number.isSafeInteger(value) || value < 0) fail('INVALID_CLOCK');
    return value;
  }
  const viewValidators = {
    definition(bytes: string) {
      const definition = parsed<Definition>(bytes, 65536);
      encodeDefinition(definition);
      return definition;
    },
    snapshot(bytes: string) {
      const snapshot = parsed<Checkpoint>(bytes, MAX_CHECKPOINT_JSON);
      encodeCheckpoint(snapshot, snapshot.phase === 'terminal');
      return snapshot;
    },
    correspondence: validateRunRoot
  };
  const cancelledCheckpointBytes = createCancelledCheckpointEncoder({
    parse: parsed,
    encode: (value, terminal) => encodeCheckpoint(value as Checkpoint, terminal),
    maximumBytes: MAX_CHECKPOINT_JSON
  });
  const asyncView = async (tx: Tx, row: RunRow) => {
    if (protectedProfile)
      return await readProtectedSessionViewAsync<RunRow, RunRoot, Definition, Checkpoint>(tx, row, {
        validators: viewValidators,
        parse: parsed,
        validateCheckpoint: validateRuntimeCheckpoint
      });
    return await readSessionRowViewAsync<RunRow, RunRoot, Definition, Checkpoint, Tx>(
      tx,
      row,
      viewValidators,
      async (tx: Tx, _row, state) => {
        if (ordinary) {
          validateRuntimeCheckpoint(state.snapshot, state.definition);
          await readSessionResponseAsync(tx, state, { interaction, parse: parsed });
        }
      }
    );
  };
  async function validatePostgresContents(tx: Tx, tables: readonly string[], version: number) {
    const metadata = {
      dialect: 'postgres',
      profileVersion: version,
      hasTable: (name: string) => tables.includes(name)
    };
    await runSessionEffectsAsync(tx, validateContentsEffects(metadata, version));
    return metadata;
  }
  let db: Database, transaction: Transaction;
  if (postgres !== undefined) {
    const expected = scheduled
      ? 5
      : protectedProfile
        ? 4
        : interaction
          ? 6
          : ordinary
            ? 3
            : dynamicKnowledge
              ? 7
              : undefined;
    if (operation !== undefined) {
      if (operation.kind === 'cancel' && scheduled && operation.reference === undefined)
        fail('SCHEDULE_PROFILE_REQUIRED');
      const profileVersions = expected === undefined ? [2, 3, 6, 7] : [expected];
      return await withExistingPostgresSession(
        postgres,
        { profileVersion: undefined, profileVersions, readOnly },
        async (tx: Tx, tables: readonly string[], version: number) => {
          const metadata = await validatePostgresContents(tx, tables, version);
          if (scheduled && operation.reference !== undefined) {
            const cancelling = operation.kind === 'cancel';
            const fact = await runSessionEffectsAsync(
              tx,
              cancelling
                ? cancelScheduleEffects(metadata, operation.reference, false)
                : boundScheduleEffects(metadata, operation.reference)
            );
            if (fact.runId !== operation.runId) fail('SCHEDULE_BINDING_MISMATCH');
            const schedule = await scheduleViewAsync(tx, fact);
            return cancelling ? schedule : { schedule, run: schedule.run };
          }
          if (operation.kind === 'cancel') {
            const row = await cancelSessionRunAsync(
              tx,
              operation.runId,
              cancelledCheckpointBytes,
              identifier
            );
            return await asyncView(tx, row);
          }

          if (operation.kind === 'response') {
            const { input } = operation;
            validateResponseInput(input);
            const existing = await runSessionEffectsAsync(tx, responseReuseEffects(input));
            const row = await runSessionEffectsAsync(tx, getRunEffects(input.runId));
            const state = await asyncView(tx, row);
            return await runSessionEffectsAsync(
              tx,
              receiveResponseEffects(row, state, input, existing)
            );
          }
          if (operation.kind === 'control') {
            await runSessionEffectsAsync(tx, getRunEffects(operation.runId));
            return runSessionEffectsAsync(tx, controlFactFromEffects(metadata, operation.runId));
          }
          const [row] = (await tx.query('SELECT * FROM runs WHERE run_id=$1', [operation.runId]))
            .rows;
          if (!row) fail('UNKNOWN_RUN');
          const run = await asyncView(tx, row);
          if (operation.kind === 'publication') {
            const versions = await publicationFactsAsync(tx, row, run, metadata);
            const latest = versions.at(-1);
            const publication = latest
              ? matchPublication(validatePublicationReceipt(latest.receipt), versions)
              : null;
            const parts = operation.includeParts
              ? await runSessionEffectsAsync(tx, readResearchDeliveryPartsEffects(metadata, row))
              : undefined;
            return { run, publication, parts };
          }
          return { run };
        }
      );
    }
    const ownerOptions = {
      kind: 'session' as const,
      profileVersion: expected,
      readOnly,
      existingOnly
    };
    let metadata!: Metadata;
    const inspect = async (tx: Tx, tables: readonly string[], version: number) => {
      if (
        !(scheduled
          ? version === 5
          : protectedProfile
            ? version === 4
            : [2, 3, 6, 7].includes(version))
      )
        fail('UNSUPPORTED_SESSION_SCHEMA');
      metadata = await validatePostgresContents(tx, tables, version);
    };
    await preparePostgresOwner(postgres, ownerOptions, inspect);
    // Metadata only. PostgreSQL operations always acquire a scoped native
    // transaction; a missed SQLite code path fails before issuing any SQL.
    const forbid = () => fail('POSTGRES_SYNC_SESSION_DISABLED');
    db = Object.freeze({
      ...metadata,
      transaction: forbid,
      consistentRead: forbid,
      row: forbid,
      rows: forbid,
      scan: forbid,
      change: forbid,
      exec: forbid,
      close() {}
    });
    transaction = db.transaction!;
  } else {
    requireDeclaredPostgresBinding(postgres);
    const { APP_ID, openLocal } = await import('./sqlite-owner.mts');
    ({ directory, db, transaction } = await openLocal({
      directory,
      readOnly,
      existingOnly,
      validateSchema: (connection) => validateSchema(connection, APP_ID),
      isClosed: () => closed,
      schemas: scheduled
        ? [...schemas, ...scheduleSchemas]
        : protectedProfile
          ? [...schemas, ...protectedSchemas]
          : interaction
            ? [...schemas, interactionSchema]
            : ordinary
              ? [...schemas, responseSchema]
              : schemas,
      version: scheduled
        ? 5
        : protectedProfile
          ? 4
          : interaction
            ? 6
            : ordinary
              ? 3
              : dynamicKnowledge
                ? 7
                : SCHEMA_VERSION
    }));
  }
  const observe = postgres === undefined ? transaction : db.consistentRead!;
  function* getRunEffects(runId: string): Statements<RunRow> {
    if (!identifier(runId)) fail('INVALID_RUN_ID');
    const row = (yield ['row', 'SELECT * FROM runs WHERE run_id=$1', runId]) as RunRow | undefined;
    if (!row) fail('UNKNOWN_RUN');
    return row;
  }
  const getRun = (runId: string) => runSessionEffectsSync(db, getRunEffects(runId));
  const getRoot = (rootId: string) => {
    const row = db.row('SELECT * FROM roots WHERE root_id=$1', rootId);
    if (!row) fail('CORRUPT_ROOT');
    return row;
  };
  function validateViewProfile(row: RunRow, state: State) {
    const { snapshot, definition } = state;
    if (ordinary) {
      validateRuntimeCheckpoint(snapshot, definition);
      responseFacts(row, state);
    }
    if (protectedProfile) {
      validateRuntimeCheckpoint(snapshot, definition);
      validateProtectedSessionView(row, state, authorityFrom(db));
    }
  }
  function view(row: RunRow) {
    return readSessionRowViewSync<RunRow, RunRoot, Definition, Checkpoint>(
      db,
      row,
      viewValidators,
      validateViewProfile
    );
  }
  function interactionFacts(row: RunRow, state?: State) {
    const slots = db.rows(INTERACTION_ROWS_SQL, row.run_id);
    return validateStoredInteractions(slots, state ?? view(row), parsed);
  }
  function responseFacts(row: RunRow, state?: State) {
    if (!ordinary) fail('ORDINARY_PROFILE_REQUIRED');
    if (interaction) return interactionFacts(row, state).at(-1) ?? null;
    const slot = db.row(RESPONSE_ROW_SQL, row.run_id);
    return validateStoredResponse(slot, state ?? view(row), parsed);
  }
  function validateResponseInput(input: ResponseInput) {
    if (
      !object(input) ||
      Object.keys(input).sort().join(',') !== 'questionId,responseId,runId,text'
    )
      fail('INVALID_ORDINARY_RESPONSE');
    for (const key of ['runId', 'questionId', 'responseId'] as const) responseId(input[key]);
    responseText(input.text);
  }
  function responseTable() {
    return interaction ? 'human_interactions' : 'ordinary_responses';
  }
  function* responseReuseEffects(input: ResponseInput): Statements<ResponseKey | undefined> {
    if (!ordinary) fail('ORDINARY_PROFILE_REQUIRED');
    const existing = (yield [
      'row',
      `SELECT run_id,question_id FROM ${responseTable()} WHERE response_id=$1`,
      input.responseId
    ]) as ResponseKey | undefined;
    if (existing && (existing.run_id !== input.runId || existing.question_id !== input.questionId))
      fail('RESPONSE_ID_CONFLICT');
    return existing;
  }
  function* responseHistoryEffects(row: RunRow, state: State): Statements<ResponseFact[]> {
    if (!ordinary) fail('ORDINARY_PROFILE_REQUIRED');
    return interaction
      ? validateStoredInteractions(
          (yield ['rows', INTERACTION_ROWS_SQL, row.run_id]) as InteractionRow[],
          state,
          parsed
        )
      : [
          validateStoredResponse(
            (yield ['row', RESPONSE_ROW_SQL, row.run_id]) as InteractionRow | undefined,
            state,
            parsed
          )
        ].filter((fact) => fact !== null);
  }
  function displayResponseHistory(facts: ResponseFact[], state: State) {
    return facts.map((f) => ({
      ...structuredClone(f),
      state: f.adoption
        ? 'adopted'
        : state.status !== 'active' || state.rootStatus !== 'active'
          ? 'unavailable'
          : now() >= f.deadlineAt
            ? 'expired'
            : f.receipt
              ? 'received-not-adopted'
              : 'awaiting-response'
    }));
  }
  function confirmResponseFact(facts: ResponseFact[], call: Call, result: unknown) {
    const fact = interaction ? facts.find((f) => f.call.id === call.id) : facts[0];
    if (
      !fact?.adoption ||
      responseCanonical(call) !== responseCanonical(fact.call) ||
      responseCanonical(result) !==
        responseCanonical(interaction ? interactionResult(fact) : responseResult(fact))
    )
      fail('INVALID_ORDINARY_RESPONSE');
    return true;
  }
  function* receiveResponseEffects(
    row: RunRow,
    state: State,
    input: ResponseInput,
    existing: ResponseKey | undefined
  ): Statements<ResponseReceipt> {
    const facts = yield* responseHistoryEffects(row, state);
    const fact = facts.find((value) => value?.questionId === input.questionId);
    if (!fact) {
      if (existing) fail('RESPONSE_ID_CONFLICT');
      fail('UNKNOWN_QUESTION');
    }
    if (fact.receipt) {
      if (fact.receipt.responseId === input.responseId && fact.receipt.text === input.text)
        return structuredClone(fact.receipt);
      fail(
        fact.receipt.responseId === input.responseId
          ? 'RESPONSE_ID_CONFLICT'
          : 'QUESTION_ALREADY_ANSWERED'
      );
    }
    const root = active(
      row,
      ((yield ['row', 'SELECT * FROM roots WHERE root_id=$1', row.root_id]) as
        RunRoot | undefined) ?? null
    );
    const time = now();
    if (Math.min(root.deadline_at, fact.deadlineAt) <= time) fail('DEADLINE_EXPIRED');
    fact.receipt = {
      responseId: input.responseId,
      text: input.text,
      responseHash: responseHash(input.text),
      receivedAt: time
    };
    if (interaction) validateInteractionFacts(facts, state);
    else validateResponseFact(fact, state);
    yield [
      'change',
      `UPDATE ${responseTable()} SET response_id=$1,fact=$2 WHERE run_id=$3 AND question_id=$4`,
      input.responseId,
      json(fact),
      input.runId,
      fact.questionId
    ];
    return structuredClone(fact.receipt);
  }
  function originalResponseState(state: State, expected: Checkpoint, phase: string) {
    if (
      state.snapshot.phase !== phase ||
      responseCanonical(state.snapshot) !== responseCanonical(expected)
    )
      fail('STALE_RESPONSE_CHECKPOINT');
    return state;
  }
  function active(row: RunRow, root: RunRoot | null = getRoot(row.root_id)) {
    if (!root) fail('CORRUPT_ROOT');
    if (row.status === 'cancelled' || root.status === 'cancelled') fail('RUN_CANCELLED');
    if (row.status !== 'active' || root.status !== 'active') fail('RUN_TERMINAL');
    return root;
  }
  function checkWriter(
    row: RunRow,
    root: RunRoot,
    owner: string,
    fence: number,
    checkDeadline = true
  ) {
    if (!root) fail('CORRUPT_ROOT');
    if (row.status === 'cancelled' || root.status === 'cancelled') fail('RUN_CANCELLED');
    if (row.status !== 'active' || root.status !== 'active') fail('RUN_TERMINAL');
    const time = now();
    if (row.owner !== owner || row.fence !== fence || row.lease_until <= time) fail('STALE_WRITER');
    if (
      checkDeadline &&
      Math.min(root.deadline_at, parsed<Definition>(row.definition, 65536).deadlineAt) <= time
    )
      fail('DEADLINE_EXPIRED');
    return row;
  }
  function writer(runId: string, owner: string, fence: number, checkDeadline = true) {
    const row = getRun(runId);
    return checkWriter(row, getRoot(row.root_id), owner, fence, checkDeadline);
  }
  async function withPostgresSessionOperation<T>(
    readOnly: boolean,
    effect: (tx: Tx) => T | Promise<T>
  ): Promise<T> {
    if (closed) fail('SESSION_CLOSED');
    if (!postgres) fail('POSTGRES_CONFIG');
    return withExistingPostgresSession(
      postgres,
      { profileVersion: db.profileVersion, profileVersions: undefined, readOnly },
      (tx: Tx) => {
        if (closed) fail('SESSION_CLOSED');
        return effect(tx);
      }
    );
  }
  function withExistingPostgresRun<T>(
    runId: string,
    effect: (tx: Tx, row: RunRow) => T | Promise<T>,
    readOnly = false
  ): Promise<T> {
    return withPostgresSessionOperation(readOnly, async (tx: Tx) => {
      const row = await runSessionEffectsAsync(tx, getRunEffects(runId));
      return effect(tx, row);
    });
  }
  async function withClaimedPostgresWriter<T>(
    runId: string,
    owner: string,
    fence: number,
    checkDeadline: boolean,
    effect: (tx: Tx, row: RunRow, root: RunRoot) => T | Promise<T>
  ): Promise<T> {
    return await withExistingPostgresRun(runId, async (tx: Tx, row) => {
      const root = (await tx.query('SELECT * FROM roots WHERE root_id=$1', [row.root_id])).rows[0];
      checkWriter(row, root, owner, fence, checkDeadline);
      return await effect(tx, row, root);
    });
  }
  function validateCheckpointTransition(row: RunRow, snapshot: Checkpoint, readView: () => State) {
    const proof = snapshot.result?.validation;
    if (proof?.schemaVersion === ORIGINAL_READ_CORRECTION) {
      const prior = parsed<Checkpoint>(row.snapshot, MAX_CHECKPOINT_JSON);
      const definition = parsed<Definition>(row.definition, 65536);
      const call = prior.proposal?.calls?.[0];
      const source = prior.host?.results?.find(
        (entry) => entry.kind === 'source' && entry.resultRef === proof.resultRef
      );
      if (
        definition.config.hostProjection !== 'host-results@3' ||
        prior.phase !== 'proposal-sealed' ||
        prior.cursor !== 0 ||
        prior.proposal?.calls?.length !== 1 ||
        call?.name !== 'read_result' ||
        call.arguments.resultRef !== proof.resultRef ||
        proof.runId !== row.run_id ||
        proof.grantId !== definition.grantId ||
        !source ||
        source.recordSha256 !== proof.sourceRecordSha256 ||
        proof.requestHash !== createHash('sha256').update(canonical(call)).digest('hex') ||
        prior.inFlight ||
        prior.gatewayOutcome !== 'settled' ||
        prior.unknownEffects.length ||
        prior.partialEffects.length ||
        snapshot.phase !== 'result-committed' ||
        snapshot.cursor !== 0 ||
        snapshot.result!.dispatched !== false ||
        snapshot.result!.callId !== call.id ||
        snapshot.toolsDispatched !== prior.toolsDispatched ||
        canonical(snapshot.proposal) !== canonical(prior.proposal) ||
        canonical(snapshot.host) !== canonical(prior.host)
      ) {
        fail('ORIGINAL_READ_CORRECTION_TRANSITION');
      }
    }
    if (proof?.schemaVersion === 'builtin-report-reference-validation@1') {
      const prior = parsed<Checkpoint>(row.snapshot, MAX_CHECKPOINT_JSON),
        definition = parsed<Definition>(row.definition, 65536),
        call = prior.proposal?.calls?.[prior.cursor];
      if (
        snapshot.phase !== 'result-committed' ||
        prior.phase !== 'proposal-sealed' ||
        prior.cursor !== 0 ||
        prior.proposal?.calls?.length !== 1 ||
        call?.name !== 'save_report' ||
        canonical(snapshot.proposal) !== canonical(prior.proposal) ||
        snapshot.cursor !== prior.cursor ||
        proof.runId !== row.run_id ||
        proof.grantId !== definition.grantId ||
        proof.requestHash !== createHash('sha256').update(canonical(call)).digest('hex') ||
        canonical(proof.basis) !== canonical(prior.host?.results) ||
        canonical(snapshot.host) !== canonical(prior.host) ||
        prior.host?.saveAttempted !== false ||
        prior.host?.receipt !== null ||
        prior.inFlight ||
        prior.gatewayOutcome !== 'settled' ||
        prior.unknownEffects?.length ||
        prior.partialEffects?.length ||
        snapshot.result!.dispatched !== false ||
        snapshot.result!.callId !== call.id
      )
        fail('REFERENCE_CORRECTION_TRANSITION');
    }
    if (snapshot.result?.deliveryAssessment) {
      const prior = parsed<Checkpoint>(row.snapshot, MAX_CHECKPOINT_JSON),
        call = prior.proposal?.calls?.[prior.cursor]!;
      if (
        prior.phase !== 'proposal-sealed' ||
        prior.cursor !== 0 ||
        prior.proposal?.calls?.length !== 1 ||
        snapshot.phase !== 'result-committed' ||
        snapshot.cursor !== 0 ||
        canonical(snapshot.proposal) !== canonical(prior.proposal) ||
        canonical(snapshot.messages) !== canonical(prior.messages) ||
        canonical(snapshot.host) !== canonical(prior.host) ||
        snapshot.toolsDispatched !== prior.toolsDispatched ||
        snapshot.rounds !== prior.rounds ||
        canonical(snapshot.usedIds) !==
          canonical([...prior.usedIds, ...(prior.usedIds.includes(call?.id) ? [] : [call?.id])])
      )
        fail('REPORT_DELIVERY_TRANSITION');
      const consumed = {
        ...snapshot,
        phase: 'result-consumed',
        cursor: 1,
        result: null,
        messages: [...snapshot.messages, { role: 'tool', callId: call.id, result: snapshot.result }]
      };
      verifyReportDeliveryState(
        { ...readView(), snapshot: consumed },
        {
          content: {
            text: call.arguments.text,
            assessment: publicReportAssessment(
              snapshot.result.deliveryAssessment,
              call.arguments.text
            )
          }
        }
      );
    }
    const previous = parsed<Checkpoint>(row.snapshot, MAX_CHECKPOINT_JSON);
    if (previous.result?.deliveryAssessment && snapshot.phase === 'result-consumed') {
      if (
        canonical(snapshot.messages) !==
          canonical([
            ...previous.messages,
            { role: 'tool', callId: previous.result.callId, result: previous.result }
          ]) ||
        canonical(snapshot.host) !== canonical(previous.host) ||
        canonical(snapshot.proposal) !== canonical(previous.proposal)
      )
        fail('REPORT_DELIVERY_TRANSITION');
      const call = previous.proposal!.calls[0];
      verifyReportDeliveryState(
        { ...readView(), snapshot },
        {
          content: {
            text: call.arguments.text,
            assessment: publicReportAssessment(
              previous.result.deliveryAssessment,
              call.arguments.text
            )
          }
        }
      );
    }
  }
  // Publication remains a narrow body owner inside the existing Session transaction.
  function publicationScope(row: RunRow, state = view(row)) {
    if (row.parent_run_id !== null || row.root_id !== row.run_id)
      fail('PUBLICATION_SCOPE_MISMATCH');
    const bound = state.definition.bindings.adapters.find(
      (item) => item.id === PUBLICATION_BINDING.id
    );
    if (canonical(bound) !== canonical(PUBLICATION_BINDING)) fail('PUBLICATION_BINDING_MISMATCH');
    return state;
  }
  function* protectedScopeEffects(row: RunRow): Statements<{
    authority: ReturnType<typeof validateDocumentAuthorityRows>;
    definition: Definition;
  }> {
    if (!protectedProfile) fail('DOCUMENT_PROFILE_REQUIRED');
    const authority = yield* authorityFromEffects(),
      definition = parsed<Definition>(row.definition, 65536);
    encodeDefinition(definition);
    validateProtectedSessionScope(row, definition, authority);
    return { authority, definition };
  }
  function currentDependencies(row: RunRow) {
    return runSessionEffectsSync(db, currentDependenciesEffects(db, row));
  }
  function* currentDependenciesEffects(connection: Metadata, row: RunRow): Statements<Source[]> {
    if (!protectedProfile) return [];
    const { authority, definition } = yield* protectedScopeEffects(row),
      dependencies = (yield [
        'rows',
        'SELECT * FROM protected_dependencies WHERE run_id=$1 ORDER BY result_ref',
        row.run_id
      ]) as { run_id: string; result_ref: string; fact: string }[];
    const hints = (yield [
      'rows',
      'SELECT * FROM protected_query_facts WHERE run_id=$1 ORDER BY call_id',
      row.run_id
    ]) as QueryRow[];
    if (hints.length > definition.limits.maxTools) fail('PROTECTED_QUERY_LIMIT');
    for (const hint of hints) yield* queryFactFromEffects(connection, hint, true);
    if (dependencies.length > 4) fail('PROTECTED_DEPENDENCY_LIMIT');
    const facts = [];
    for (const item of dependencies) {
      const fact = parsed<Source>(item.fact, 4096),
        grant = yield* grantFromEffects(connection, fact.documentId);
      validateProtectedSourceBinding(fact, authority, grant.manifest);
      if (
        item.result_ref !== fact.resultRef ||
        !definition.config.allowedDocuments!.includes(fact.documentId)
      )
        fail('PROTECTED_SCOPE_MISMATCH');
      if (grant.status !== 'allowed') fail('DOCUMENT_REVOKED');
      facts.push(fact);
    }
    return facts;
  }
  function* initializeDocumentLibraryEffects(
    connection: Metadata,
    manifests: Manifest[]
  ): Statements<Authority> {
    if (!protectedProfile) fail('DOCUMENT_PROFILE_REQUIRED');
    if (!Array.isArray(manifests) || manifests.length !== 2) fail('INVALID_DOCUMENT_LIBRARY');
    const values = manifests
      .map(validateDocumentManifest)
      .sort((a, b) => a.documentId.localeCompare(b.documentId));
    if (values.map((x) => x.documentId).join(',') !== 'atlas-a,atlas-b')
      fail('INVALID_DOCUMENT_LIBRARY');
    if (yield ['row', 'SELECT 1 FROM document_authority']) {
      const authority = yield* authorityFromEffects();
      for (const m of values)
        if (
          (yield* grantFromEffects(connection, m.documentId)).manifest_hash !==
          documentManifestHash(m)
        )
          fail('DOCUMENT_LIBRARY_ALREADY_INITIALIZED');
      return authority;
    }
    if (yield ['row', 'SELECT 1 FROM runs UNION ALL SELECT 1 FROM document_grants'])
      fail('CORRUPT_DOCUMENT_GRANT');
    const authority = {
      schemaVersion: 'document-authority@1',
      authorityId: 'authority-' + randomUUID(),
      libraryId: 'library-' + randomUUID()
    };
    yield ['change', 'INSERT INTO document_authority VALUES(1,$1)', json(authority, 4096)];
    for (const m of values)
      yield [
        'change',
        "INSERT INTO document_grants VALUES($1,$2,$3,1,'allowed')",
        m.documentId,
        json(m, 4096),
        documentManifestHash(m)
      ];
    return authority;
  }
  function* verifyProtectedQueryResultEffects(
    connection: Metadata,
    row: RunRow,
    call: Call,
    value: unknown
  ): Statements<ReturnType<typeof queryValue>> {
    if (!protectedProfile) fail('DOCUMENT_PROFILE_REQUIRED');
    const runId = row.run_id;
    yield* currentDependenciesEffects(connection, row);
    fields(call, ['id', 'name', 'arguments'], [], 'INVALID_PROTECTED_QUERY');
    fields(call.arguments, ['query'], [], 'INVALID_PROTECTED_QUERY');
    if (call.name !== 'search_pages' || !identifier(call.id)) fail('INVALID_PROTECTED_QUERY');
    const item = (yield [
      'row',
      'SELECT * FROM protected_query_facts WHERE run_id=$1 AND call_id=$2',
      runId,
      call.id
    ]) as QueryRow | undefined;
    if (!item) fail('PROTECTED_QUERY_UNBOUND');
    const fact = yield* queryFactFromEffects(connection, item, true);
    json(value, 4096);
    if (
      fact.querySha256 !== queryHash(call.arguments.query) ||
      canonical(value) !== canonical(queryValue(fact))
    )
      fail('PROTECTED_QUERY_MISMATCH');
    return queryValue(fact);
  }
  function* readProtectedOutputEffects(
    connection: Metadata,
    row: RunRow,
    request: OutputRead,
    proof: ReadProof
  ): Statements<unknown> {
    if (!protectedProfile) fail('DOCUMENT_PROFILE_REQUIRED');
    const output = yield* registeredOutputEffects(connection, row);
    if (!output) fail('PROTECTED_OUTPUT_UNREGISTERED');
    fields(request, ['kind'], ['artifactId', 'revisionId', 'index'], 'INVALID_PROTECTED_READ');
    const keys = {
      report: ['kind', 'artifactId'],
      attachment: ['kind', 'artifactId'],
      metadata: ['kind', 'artifactId'],
      revision: ['kind', 'revisionId'],
      source: ['kind', 'revisionId', 'index']
    }[request.kind];
    if (!keys) fail('INVALID_PROTECTED_READ');
    fields(request, keys, [], 'INVALID_PROTECTED_READ');
    const attachmentIndex = output.attachmentDescriptors.findIndex(
        (item) => item.artifactId === request.artifactId
      ),
      descriptor =
        request.artifactId === output.reportDescriptor.artifactId
          ? output.reportDescriptor
          : output.attachmentDescriptors[attachmentIndex];
    if (
      (request.artifactId !== undefined &&
        (!descriptor ||
          (request.kind === 'report' && descriptor !== output.reportDescriptor) ||
          (request.kind === 'attachment' && attachmentIndex < 0))) ||
      (request.revisionId !== undefined && request.revisionId !== output.revisionId)
    )
      fail('PROTECTED_SCOPE_MISMATCH');
    if (
      !proof ||
      canonical(proof.output) !== canonical(output) ||
      !Buffer.isBuffer(proof.revisionBytes) ||
      proof.revisionBytes.length > 5242880
    )
      fail('INVALID_PROTECTED_READ');
    let record;
    try {
      record = JSON.parse(proof.revisionBytes.toString()) as {
        sources: unknown[];
        dependencies: unknown[];
      };
    } catch {
      fail('INVALID_PROTECTED_READ');
    }
    if (!Array.isArray(record.dependencies) || record.dependencies.length > 4)
      fail('INVALID_PROTECTED_READ');
    const current = yield* currentDependenciesEffects(connection, row);
    const dependencies: Dependency[] = [];
    for (const dep of record.dependencies) {
      const matched = current.find((item) => canonical(item) === canonical(dep));
      if (!matched) fail('PROTECTED_SOURCE_UNBOUND');
      dependencies.push(matched);
    }
    validateProtectedOutputProof(proof, yield* outputProtectionEffects(row), dependencies);
    if (request.kind === 'report') return Buffer.from(proof.reportBytes);
    if (request.kind === 'attachment') return Buffer.from(proof.attachmentBytes[attachmentIndex]);
    if (request.kind === 'metadata') return structuredClone(descriptor);
    if (request.kind === 'revision') return structuredClone(record);
    if (
      !Number.isSafeInteger(request.index) ||
      request.index! < 0 ||
      request.index! >= record.sources.length
    )
      fail('INVALID_PROTECTED_READ');
    return validateProtectedSourcePayload(record.sources[request.index!]);
  }
  function* consumeProtectedSourceEffects(
    connection: Metadata,
    row: RunRow,
    source: Source,
    resultRef: string
  ): Statements<unknown> {
    if (!protectedProfile) fail('DOCUMENT_PROFILE_REQUIRED');
    const sourceCopy = validateProtectedSourcePayload(source),
      dependencies = yield* currentDependenciesEffects(connection, row),
      dep = dependencies.find((d) => d.resultRef === resultRef);
    if (!dep) fail('PROTECTED_SOURCE_UNBOUND');
    const { authority } = yield* protectedScopeEffects(row),
      grant = yield* grantFromEffects(connection, dep.documentId);
    const actual = bindProtectedSource({
      authority,
      manifest: grant.manifest,
      source: sourceCopy,
      resultRef
    });
    if (canonical(actual) !== canonical(dep)) fail('PROTECTED_SCOPE_MISMATCH');
    return sourceCopy;
  }
  function* revokeDocumentEffects(
    connection: Metadata,
    input: { documentId: string; authorityId: string; libraryId: string; expectedRevision: number }
  ): Statements<Revocation> {
    if (!protectedProfile) fail('DOCUMENT_PROFILE_REQUIRED');
    fields(input, ['authorityId', 'libraryId', 'documentId', 'expectedRevision']);
    const authority = yield* authorityFromEffects();
    if (
      input.authorityId !== authority.authorityId ||
      input.libraryId !== authority.libraryId ||
      !Number.isSafeInteger(input.expectedRevision) ||
      input.expectedRevision < 1
    )
      fail('PROTECTED_SCOPE_MISMATCH');
    const grant = yield* grantFromEffects(connection, input.documentId);
    if (grant.status === 'revoked')
      return {
        documentId: grant.document_id,
        status: 'revoked',
        authRevision: grant.auth_revision,
        idempotent: true
      };
    if (input.expectedRevision !== grant.auth_revision) fail('DOCUMENT_REVISION_MISMATCH');
    yield [
      'change',
      "UPDATE document_grants SET status='revoked',auth_revision=2 WHERE document_id=$1",
      grant.document_id
    ];
    return {
      documentId: grant.document_id,
      status: 'revoked',
      authRevision: 2,
      idempotent: false
    };
  }
  function protectedOutputList(output: OutputFact | null) {
    return output
      ? [
          {
            revisionId: output.revisionId,
            reportId: output.reportDescriptor.artifactId,
            attachmentIds: [...output.reportReceipt.attachmentIds]
          }
        ]
      : [];
  }
  // These are the same authority, proof and revocation effects on the same
  // scoped Session owner. Fresh PostgreSQL reads own a repeatable snapshot.
  const protectedAsyncReads =
    postgres !== undefined && protectedProfile
      ? {
          protectedDependenciesAsync(runId: string) {
            return withExistingPostgresRun(
              runId,
              (tx: Tx, row) => runSessionEffectsAsync(tx, currentDependenciesEffects(db, row)),
              true
            );
          },
          verifyProtectedQueryResultAsync(runId: string, call: Call, value: unknown) {
            return withExistingPostgresRun(
              runId,
              (tx: Tx, row) =>
                runSessionEffectsAsync(tx, verifyProtectedQueryResultEffects(db, row, call, value)),
              true
            );
          },
          consumeProtectedSourceAsync(runId: string, source: Source, resultRef: string) {
            return withExistingPostgresRun(
              runId,
              (tx: Tx, row) =>
                runSessionEffectsAsync(
                  tx,
                  consumeProtectedSourceEffects(db, row, source, resultRef)
                ),
              true
            );
          },
          protectedOutputAsync(runId: string) {
            return withExistingPostgresRun(
              runId,
              (tx: Tx, row) => runSessionEffectsAsync(tx, registeredOutputEffects(db, row)),
              true
            );
          },
          listProtectedOutputsAsync(runId: string) {
            return this.protectedOutputAsync(runId).then(protectedOutputList);
          },
          readProtectedOutputAsync(runId: string, request: OutputRead, proof: ReadProof) {
            return withExistingPostgresRun(
              runId,
              (tx: Tx, row) =>
                runSessionEffectsAsync(tx, readProtectedOutputEffects(db, row, request, proof)),
              true
            );
          }
        }
      : {};
  function* outputProtectionEffects(
    row: RunRow
  ): Statements<ReturnType<typeof protectedSessionArtifactScope>> {
    const { authority } = yield* protectedScopeEffects(row);
    return protectedSessionArtifactScope(row, authority);
  }
  function registeredOutput(row: RunRow) {
    return runSessionEffectsSync(db, registeredOutputEffects(db, row));
  }
  function* registeredOutputEffects(
    connection: Metadata,
    row: RunRow
  ): Statements<OutputFact | null> {
    yield* currentDependenciesEffects(connection, row);
    return yield* storedOutputEffects(row);
  }
  function* storedOutputEffects(row: RunRow): Statements<OutputFact | null> {
    const item = (yield [
      'row',
      'SELECT fact FROM protected_outputs WHERE run_id=$1',
      row.run_id
    ]) as { run_id: string; fact: string } | undefined;
    if (!item) return null;
    const { authority } = yield* protectedScopeEffects(row);
    return validateProtectedOutputFact(
      parsed(item.fact, PROTECTED_OUTPUT_BYTES),
      protectedSessionArtifactScope(row, authority)
    );
  }
  function* requiredReportEffects(connection: Metadata, row: RunRow): Statements<OutputFact> {
    const output = yield* registeredOutputEffects(connection, row);
    if (!output) fail('PROTECTED_REPORT_REQUIRED');
    const state = parsed<Checkpoint>(row.snapshot, MAX_CHECKPOINT_JSON),
      receipt = output.reportReceipt;
    if (canonical(state.host?.receipt) !== canonical(receipt)) fail('PROTECTED_REPORT_REQUIRED');
    const groupCalls = state.messages.flatMap((m) =>
        m.role === 'assistant' ? (m.calls ?? []) : []
      ),
      call = groupCalls.find((c) => c.id === receipt.operationId);
    const result = state.messages.find(
      (m) => m.role === 'tool' && m.callId === receipt.operationId
    )?.result;
    if (
      call?.name !== 'save_report' ||
      result?.callId !== call.id ||
      result.status !== 'succeeded' ||
      result.dispatched !== true ||
      canonical(result.value) !== canonical(receipt) ||
      result.partialPaths?.length ||
      result.artifactEffects?.length ||
      result.memoryEffect ||
      result.error
    )
      fail('PROTECTED_REPORT_REQUIRED');
    return output;
  }
  function publicationFacts(row: RunRow) {
    publicationScope(row);
    return runSessionEffectsSync(db, publicationRowsEffects(db, row));
  }
  async function publicationFactsAsync(tx: Tx, row: RunRow, state: State, metadata: Metadata = db) {
    publicationScope(row, state);
    return runSessionEffectsAsync(tx, publicationRowsEffects(metadata, row));
  }
  function* publicationRowsEffects(metadata: Metadata, row: RunRow): Statements<Published[]> {
    yield* currentDependenciesEffects(metadata, row);
    const versions = (yield [
      'rows',
      'SELECT * FROM publication_versions WHERE run_id=$1 ORDER BY revision',
      row.run_id
    ]) as Version[];
    const slot = (yield [
      'row',
      'SELECT event FROM publication_events WHERE run_id=$1',
      row.run_id
    ]) as { event: string } | undefined;
    let protectedOutput;
    if (protectedProfile && versions.length) {
      try {
        protectedOutput = yield* storedOutputEffects(row);
      } catch {
        fail('PUBLICATION_IDENTITY_UNAVAILABLE');
      }
    }
    return decodePublicationFacts(row, versions, slot, protectedOutput);
  }
  function decodePublicationFacts(
    row: RunRow,
    versions: Version[],
    slot: { event: string } | undefined,
    protectedOutput: unknown
  ) {
    if (!versions.length) {
      if (slot) fail('PUBLICATION_IDENTITY_UNAVAILABLE');
      return [];
    }
    try {
      if (versions.length > 3 || !slot) fail('PUBLICATION_IDENTITY_UNAVAILABLE');
      const values = versions.map((version, index) => {
        if (version.root_id !== row.root_id || version.revision !== index + 1)
          fail('PUBLICATION_IDENTITY_UNAVAILABLE');
        const content = parsed(version.body, MAX_PUBLICATION_JSON);
        const prepared = validatePublication({
          schemaVersion: 'publication@1',
          runId: row.run_id,
          rootId: row.root_id,
          blockId: 'answer',
          content,
          payloadHash: version.payload_hash
        });
        const binding = parsed<{
          definitionHash: string;
          hostHash: string;
          protectedOutputHash?: string;
        }>(version.binding, 1024);
        fields(binding, [
          'definitionHash',
          'hostHash',
          ...(protectedProfile ? ['protectedOutputHash'] : [])
        ]);
        if (protectedProfile) {
          if (
            !protectedOutput ||
            binding.protectedOutputHash !== digest(canonical(protectedOutput))
          )
            fail('PUBLICATION_IDENTITY_UNAVAILABLE');
        }
        if (
          binding.definitionHash !== digest(row.definition) ||
          !hash(binding.hostHash) ||
          digest(canonical(binding)) !== version.binding_hash
        )
          fail('PUBLICATION_IDENTITY_UNAVAILABLE');
        const receipt = validatePublicationReceipt({
          schemaVersion: 'publication-receipt@1',
          runId: row.run_id,
          rootId: row.root_id,
          blockId: 'answer',
          revision: version.revision,
          deliveryOrdinal: 1,
          payloadHash: prepared.payloadHash,
          bindingHash: version.binding_hash
        });
        return { receipt, content: structuredClone(prepared.content) };
      });
      if (
        canonical(parsed(slot.event, MAX_PUBLICATION_JSON)) !==
        canonical(committedPublicationEvent(values.at(-1)))
      )
        fail('PUBLICATION_IDENTITY_UNAVAILABLE');
      return values;
    } catch {
      fail('PUBLICATION_IDENTITY_UNAVAILABLE');
    }
  }
  function planPublication(
    row: RunRow,
    prepared: Prepared,
    expectedRevision: number | undefined,
    versions: Published[],
    protectedOutput: unknown
  ): Plan {
    const replacing = expectedRevision !== undefined;
    const current = versions.at(-1);
    if (replacing && !current) fail('PUBLICATION_NOT_FOUND');
    if (replacing && current!.receipt.revision !== expectedRevision)
      fail('PUBLICATION_REVISION_MISMATCH');
    const binding = {
      definitionHash: digest(row.definition),
      hostHash: digest(
        canonical(parsed<Checkpoint>(row.snapshot, MAX_CHECKPOINT_JSON).host ?? null)
      ),
      ...(protectedOutput ? { protectedOutputHash: digest(canonical(protectedOutput)) } : {})
    };
    const bindingHash = digest(canonical(binding));
    if (
      current &&
      current.receipt.payloadHash === prepared.payloadHash &&
      current.receipt.bindingHash === bindingHash
    )
      return { receipt: structuredClone(current.receipt), idempotent: true };
    if (current && !replacing) fail('PUBLICATION_REPLACE_REQUIRED');
    if (current?.receipt.revision! >= 3) fail('PUBLICATION_MODIFICATION_LIMIT');
    const receipt = validatePublicationReceipt({
      schemaVersion: 'publication-receipt@1',
      runId: row.run_id,
      rootId: row.root_id,
      blockId: 'answer',
      revision: (current?.receipt.revision ?? 0) + 1,
      deliveryOrdinal: 1,
      payloadHash: prepared.payloadHash,
      bindingHash
    });
    const event = json(
      committedPublicationEvent({ receipt, content: prepared.content }),
      MAX_PUBLICATION_JSON
    );
    return {
      receipt,
      idempotent: false,
      operations: [
        [
          'INSERT INTO publication_versions(run_id,root_id,revision,body,payload_hash,binding,binding_hash) VALUES($1,$2,$3,$4,$5,$6,$7)',
          [
            row.run_id,
            row.root_id,
            receipt.revision,
            json(prepared.content, MAX_PUBLICATION_JSON),
            receipt.payloadHash,
            json(binding, 1024),
            bindingHash
          ],
          false
        ],
        current
          ? ['UPDATE publication_events SET event=$1 WHERE run_id=$2', [event, row.run_id], true]
          : [
              'INSERT INTO publication_events(run_id,event) VALUES($1,$2)',
              [row.run_id, event],
              false
            ]
      ]
    };
  }
  function commitPublication(row: RunRow, proposed: Prepared, expectedRevision?: number) {
    publicationScope(row);
    if (protectedProfile && !currentDependencies(row).length) fail('PROTECTED_DEPENDENCY_REQUIRED');
    const protectedOutput = protectedProfile
      ? runSessionEffectsSync(db, requiredReportEffects(db, row))
      : null;
    const prepared = validatePublication(proposed);
    if (prepared.content.assessment) verifyReportDeliveryState(view(row), prepared);
    if (prepared.runId !== row.run_id || prepared.rootId !== row.root_id)
      fail('PUBLICATION_SCOPE_MISMATCH');
    if (
      expectedRevision !== undefined &&
      (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1 || expectedRevision > 3)
    )
      fail('INVALID_PUBLICATION_REVISION');
    const {
      operations = [],
      receipt,
      idempotent
    } = planPublication(row, prepared, expectedRevision, publicationFacts(row), protectedOutput);
    for (const [sql, args, requireOne] of operations) {
      const changed = db.change(sql, ...args);
      if (requireOne && changed !== 1) fail('PUBLICATION_IDENTITY_UNAVAILABLE');
    }
    return { receipt: structuredClone(receipt), idempotent };
  }
  function matchPublication(identity: Receipt, versions: Published[]) {
    const value = versions.find((item) => item.receipt.revision === identity.revision);
    if (!value || canonical(value.receipt) !== canonical(identity))
      fail('PUBLICATION_IDENTITY_UNAVAILABLE');
    return structuredClone(value);
  }
  async function confirmPublicationAsync(receipt: Receipt) {
    const identity = validatePublicationReceipt(receipt);
    if (closed) fail('SESSION_CLOSED');
    if (!postgres) fail('POSTGRES_CONFIG');
    return await withExistingPostgresSession(
      postgres,
      { profileVersion: db.profileVersion, profileVersions: undefined },
      async (tx: Tx) => {
        if (closed) fail('SESSION_CLOSED');
        const [row] = (await tx.query('SELECT * FROM runs WHERE run_id=$1', [identity.runId])).rows;
        if (!row) fail('UNKNOWN_RUN');
        if (scheduled) await assertScheduledWorkRun(tx, row, scheduledWorkReference(row.run_id));
        const state = await asyncView(tx, row);
        return matchPublication(identity, await publicationFactsAsync(tx, row, state));
      }
    );
  }
  function cancelRoot(rootId: string) {
    cancelSessionRootSync(db, rootId, cancelledCheckpointBytes);
  }
  function* controlRunEffects(
    runId: string,
    options: ControlOptions,
    kind: ControlKind
  ): ControlStatements {
    fields(
      options,
      [
        'controlId',
        'expectedDefinitionHash',
        'expectedCheckpointHash',
        ...(kind === 'continuation-handoff' ? ['targetRunId'] : [])
      ],
      [],
      'INVALID_CONTROL_REQUEST'
    );
    const { controlId, expectedDefinitionHash, expectedCheckpointHash } = options,
      targetRunId = options.targetRunId ?? null;
    if (
      !identifier(controlId) ||
      !hash(expectedDefinitionHash) ||
      !hash(expectedCheckpointHash) ||
      (kind === 'continuation-handoff' && (!identifier(targetRunId) || targetRunId === runId))
    )
      fail('INVALID_CONTROL_REQUEST');
    if (scheduled || (kind === 'continuation-handoff' && protectedProfile))
      fail('CONTROL_PROFILE_UNSUPPORTED');
    const row = yield* getRunEffects(runId),
      state = (yield ['view', row]) as State;
    if (row.parent_run_id !== null || row.root_id !== runId) fail('CONTROL_ROOT_REQUIRED');
    const old = yield* controlFactFromEffects(db, runId);
    if (old) {
      if (
        old.kind !== kind ||
        old.controlId !== controlId ||
        old.targetRunId !== targetRunId ||
        old.definitionHash !== expectedDefinitionHash ||
        old.sourceCheckpointHash !== expectedCheckpointHash
      )
        fail('CONTROL_CONFLICT');
      return old;
    }
    if (kind === 'continuation-handoff')
      active(
        row,
        ((yield ['row', 'SELECT * FROM roots WHERE root_id=$1', row.root_id]) as
          RunRoot | undefined) ?? null
      );
    if (
      digest(canonical(state.definition)) !== expectedDefinitionHash ||
      digest(canonical(state.snapshot)) !== expectedCheckpointHash
    )
      fail('CONTROL_STATE_CHANGED');
    if (kind === 'continuation-handoff') {
      const safe = (s: Checkpoint) =>
        ['ready', 'proposal-sealed', 'result-committed', 'result-consumed'].includes(s.phase) &&
        s.gatewayOutcome !== 'unknown' &&
        !s.inFlight &&
        !s.unknownEffects?.length &&
        !s.partialEffects?.length;
      if (row.owner !== null && row.lease_until > now()) fail('CONTROL_LEASE_BUSY');
      if (!safe(state.snapshot)) fail('CONTINUATION_UNSAFE');
      for (const child of (yield [
        'rows',
        'SELECT * FROM runs WHERE root_id=$1 AND run_id<>$2',
        runId,
        runId
      ]) as RunRow[]) {
        const c = (yield ['view', child]) as State;
        if (
          c.status === 'active' ||
          c.snapshot.gatewayOutcome === 'unknown' ||
          c.snapshot.inFlight ||
          c.snapshot.unknownEffects?.length ||
          c.snapshot.partialEffects?.length
        )
          fail('CONTINUATION_CHILD_UNSAFE');
      }
      if (yield ['row', 'SELECT 1 FROM runs WHERE run_id=$1', targetRunId])
        fail('CONTROL_TARGET_EXISTS');
    }
    if (!hasControlTable(db)) yield ['initialize', controlSchema];
    if (
      yield [
        'row',
        'SELECT 1 FROM session_control_facts WHERE control_id=$1 OR (target_run_id IS NOT NULL AND target_run_id=$2)',
        controlId,
        targetRunId
      ]
    )
      fail('CONTROL_CONFLICT');
    yield* cancelSessionRootEffects(runId, cancelledCheckpointBytes);
    const terminal = (yield ['view', yield* getRunEffects(runId)]) as State,
      fact = {
        schemaVersion: 'session-control-fact@1',
        kind,
        runId,
        rootId: runId,
        controlId,
        targetRunId,
        definitionHash: expectedDefinitionHash,
        sourceCheckpointHash: expectedCheckpointHash,
        terminalCheckpointHash: digest(canonical(terminal.snapshot)),
        terminalStatus: terminal.status,
        rootUsage: terminal.rootUsage,
        createdAt: now()
      };
    yield [
      'change',
      'INSERT INTO session_control_facts VALUES($1,$2,$3,$4)',
      runId,
      controlId,
      targetRunId,
      json(fact, 8192)
    ];
    return yield* controlFactFromEffects(db, runId);
  }
  function controlRun(runId: string, options: ControlOptions, kind: ControlKind) {
    return transaction(() => {
      const steps = controlRunEffects(runId, options, kind);
      let response: EffectResult | State;
      for (let step = steps.next(); ; step = steps.next(response)) {
        if (step.done) return step.value;
        const [effect, value, ...params] = step.value;
        response =
          effect === 'view'
            ? view(value)
            : effect === 'initialize'
              ? db.exec!(value)
              : db[effect](value, ...params);
      }
    });
  }
  function controlRunAsync(runId: string, options: ControlOptions, kind: ControlKind) {
    return withPostgresSessionOperation(false, async (tx: Tx) => {
      const steps = controlRunEffects(runId, options, kind);
      let response: EffectResult | State;
      for (let step = steps.next(); ; step = steps.next(response)) {
        if (step.done) return step.value;
        const [effect, value, ...params] = step.value;
        if (effect === 'initialize') fail('POSTGRES_SCHEMA_INCOMPATIBLE');
        if (effect === 'view') response = await asyncView(tx, value);
        else {
          const result = await tx.query(value, params);
          response =
            effect === 'row' ? result.rows[0] : effect === 'change' ? result.rowCount : result.rows;
        }
      }
    });
  }
  function insertRun(input: NewRun) {
    return view(runSessionEffectsSync(db, insertRunEffects(input)));
  }
  function* insertRunEffects({
    runId = 'run-' + randomUUID(),
    rootId,
    parentRunId = null,
    parentClaim,
    directory: runDirectory,
    definition,
    snapshot
  }: NewRun): Statements<RunRow> {
    if (
      db.dialect === 'postgres' &&
      hasResearchDelivery(definition) &&
      !hasResearchDeliveryTable(db)
    )
      fail('DELIVERY_SCHEMA_NOT_INSTALLED');
    const encodedDefinition = encodeDefinition(definition);
    const encodedSnapshot = encodeCheckpoint(snapshot);
    if (protectedProfile && parentRunId !== null) fail('PROTECTED_CHILD_UNSUPPORTED');
    if (ordinary && parentRunId !== null) fail('ORDINARY_CHILD_UNSUPPORTED');
    if (snapshot.phase !== 'ready' || !identifier(runId)) fail('INVALID_CHECKPOINT');
    runDirectory = safeExistingDirectory(runDirectory);
    if (protectedProfile) {
      const a = yield* authorityFromEffects();
      if (
        canonical(definition.config.documentProtection) !==
        canonical({ authorityId: a.authorityId, libraryId: a.libraryId })
      )
        fail('PROTECTED_SCOPE_MISMATCH');
      for (const documentId of definition.config.allowedDocuments!)
        yield* grantFromEffects(db, documentId);
    }
    if (yield ['row', 'SELECT 1 FROM runs WHERE run_id=$1', runId]) fail('RUN_EXISTS');
    if (parentRunId !== null && dynamicKnowledge) fail('KNOWLEDGE_QUERY_SCOPE');
    if (parentRunId !== null) {
      const parent = yield* getRunEffects(parentRunId);
      const root = active(
        parent,
        ((yield ['row', 'SELECT * FROM roots WHERE root_id=$1', parent.root_id]) as
          RunRoot | undefined) ?? null
      );
      if (
        !object(parentClaim) ||
        !identifier(parentClaim.owner) ||
        !Number.isSafeInteger(parentClaim.fence) ||
        parentClaim.fence < 1
      )
        fail('PARENT_CLAIM_REQUIRED');
      checkWriter(parent, root, parentClaim.owner, parentClaim.fence);
      if (!identifier(definition.config.taskId)) fail('CHILD_TASK_REQUIRED');
      const siblings = (yield [
        'rows',
        'SELECT definition FROM runs WHERE parent_run_id=$1',
        parentRunId
      ]) as RunRow[];
      if (
        siblings.some(
          (row) =>
            parsed<Definition>(row.definition, 65536).config.taskId === definition.config.taskId
        )
      )
        fail('CHILD_EXISTS');
      if (siblings.length >= 64) fail('CHILD_LIMIT');
      if (parent.parent_run_id !== null) fail('CHILD_DEPTH_LIMIT');
      if (rootId !== undefined && rootId !== parent.root_id) fail('ROOT_SCOPE_MISMATCH');
      rootId = parent.root_id;
      const previous = parsed<Definition>(parent.definition, 65536);
      if (
        definition.grantId !== root.grant_id ||
        definition.deadlineAt > previous.deadlineAt ||
        canonical(definition.bindings.gateway) !== canonical(previous.bindings.gateway) ||
        canonical(definition.rootLimits) !== canonical(previous.rootLimits)
      )
        fail('CHILD_SCOPE_MISMATCH');
      if (
        canonical(previous.config.documentCatalog ?? null) !==
        canonical(definition.config.documentCatalog ?? null)
      )
        fail('CHILD_SCOPE_MISMATCH');
      if (
        canonical(previous.config.pdfSnapshot ?? null) !==
        canonical(definition.config.pdfSnapshot ?? null)
      )
        fail('CHILD_SCOPE_MISMATCH');
      for (const key of ['allowedTools', 'allowedDocuments'] as const)
        if (
          previous.config[key] &&
          (!definition.config[key] ||
            definition.config[key].some((value) => !previous.config[key]!.includes(value)))
        )
          fail('CHILD_SCOPE_MISMATCH');
      for (const kind of ['plugins', 'adapters'] as const)
        if (
          definition.bindings[kind].some(
            (item) => !previous.bindings[kind].some((old) => canonical(old) === canonical(item))
          )
        )
          fail('CHILD_BINDING_MISMATCH');
    } else {
      if (rootId !== undefined && rootId !== runId) fail('ROOT_SCOPE_MISMATCH');
      rootId = runId;
      yield [
        'change',
        'INSERT INTO roots(root_id,grant_id,model_limit,tool_limit,deadline_at) VALUES($1,$2,$3,$4,$5)',
        rootId,
        definition.grantId,
        definition.rootLimits.model,
        definition.rootLimits.tool,
        definition.deadlineAt
      ];
    }
    yield [
      'change',
      'INSERT INTO runs(run_id,root_id,parent_run_id,directory,definition,snapshot,created_at) VALUES($1,$2,$3,$4,$5,$6,$7)',
      runId,
      rootId,
      parentRunId,
      runDirectory,
      encodedDefinition,
      encodedSnapshot,
      now()
    ];
    yield* initializeKnowledgeQueryEffects(db, runId) as Statements<void>;
    return yield* getRunEffects(runId);
  }
  function boundSchedule(reference: ScheduleReference) {
    return runSessionEffectsSync(db, boundScheduleEffects(db, reference));
  }
  function* boundScheduleEffects(
    connection: Metadata,
    reference: ScheduleReference
  ): Statements<ScheduleFact> {
    if (!scheduled) fail('SCHEDULE_PROFILE_REQUIRED');
    validateScheduleReference(reference);
    const fact = yield* scheduleFactEffects(connection, reference.scheduleId);
    if (scheduleCanonical(fact.reference) !== scheduleCanonical(reference))
      fail('SCHEDULE_BINDING_MISMATCH');
    return fact;
  }
  // Only this Session handle can observe its own acknowledged materialization.
  // An ambiguous COMMIT or a cold read of a persisted occurrence grants no writer.
  const freshScheduleReferences =
    scheduled && postgres ? new Map<string, ScheduleReference>() : null;
  const manualScheduleReferences =
    scheduled && postgres ? new Map<string, ScheduleReference>() : null;
  const scheduledWorkReference = (runId: string) =>
    freshScheduleReferences!.get(runId) ?? manualScheduleReferences!.get(runId);
  async function assertScheduledWorkRun(
    tx: Tx,
    row: RunRow,
    reference: ScheduleReference | undefined
  ) {
    if (!reference) fail('SCHEDULE_FRESH_WORKER_REQUIRED');
    const fact = await runSessionEffectsAsync(tx, boundScheduleEffects(db, reference));
    const { bindings, config } = fact.envelope.definition;
    if (
      fact.state !== 'materialized' ||
      fact.materializedRunId !== row.run_id ||
      !hasScheduleComposition(bindings) ||
      bindings.gateway.mode !== 'live' ||
      bindings.plugins.length ||
      config.workingInput !== undefined ||
      config.pdfSnapshot !== undefined ||
      config.allowedTools!.some(
        (tool) => !['read_page', 'read_result', 'save_report'].includes(tool)
      )
    )
      fail('SCHEDULE_BINDING_MISMATCH');
  }
  function* cancelScheduleEffects(
    connection: Metadata,
    reference: ScheduleReference,
    revoke: boolean
  ): Statements<ScheduleFact> {
    const fact = yield* boundScheduleEffects(connection, reference);
    if (['cancelled', 'revoked', 'missed'].includes(fact.state)) return fact;
    if (fact.materializedRunId !== null)
      yield* cancelSessionRootEffects(fact.materializedRunId, cancelledCheckpointBytes);
    yield [
      'change',
      'UPDATE schedule_occurrences SET state=$1,decided_at=$2 WHERE schedule_id=$3',
      revoke ? 'revoked' : 'cancelled',
      now(),
      reference.scheduleId
    ];
    return yield* boundScheduleEffects(connection, reference);
  }
  function scheduleView(
    fact: ScheduleFact,
    run = fact.materializedRunId === null ? null : view(getRun(fact.materializedRunId))
  ) {
    return {
      reference: fact.reference,
      envelope: fact.envelope,
      confirmedAt: fact.confirmedAt,
      state: fact.state,
      decidedAt: fact.decidedAt,
      materializedAt: fact.materializedAt,
      runId: fact.materializedRunId,
      run
    };
  }
  async function scheduleViewAsync(tx: Tx, fact: ScheduleFact) {
    if (fact.materializedRunId === null) return scheduleView(fact, null);
    const row = await runSessionEffectsAsync(tx, getRunEffects(fact.materializedRunId));
    return scheduleView(fact, await asyncView(tx, row));
  }
  function applyScheduleSync(effects: Statements<ScheduleResult>) {
    return transaction(() => {
      const { fact, extra } = runSessionEffectsSync(db, effects);
      return { ...scheduleView(fact), ...extra };
    });
  }
  function applyScheduleAsync(effects: Statements<ScheduleResult>) {
    return withPostgresSessionOperation(false, async (tx: Tx) => {
      const { fact, extra } = await runSessionEffectsAsync(tx, effects);
      return { ...(await scheduleViewAsync(tx, fact)), ...extra };
    });
  }
  function prepareConfirmation({ schedule, definition, snapshot }: Confirmation) {
    if (!scheduled) fail('SCHEDULE_PROFILE_REQUIRED');
    encodeDefinition(definition);
    encodeCheckpoint(snapshot);
    validateRuntimeCheckpoint(snapshot, definition);
    const prepared = prepareSchedule(schedule, definition, snapshot);
    return { schedule, encoded: json(prepared.envelope, 131072), reference: prepared.reference };
  }
  function* confirmScheduleEffects({
    schedule,
    encoded,
    reference
  }: {
    schedule: Schedule;
    encoded: string;
    reference: ScheduleReference;
  }): Statements<ScheduleResult> {
    const existing = yield [
      'row',
      'SELECT 1 FROM schedule_definitions WHERE schedule_id=$1',
      schedule.scheduleId
    ];
    if (!existing) {
      const time = now();
      if (time >= Date.parse(schedule.scheduledInstant)) fail('SCHEDULE_CONFIRMATION_TOO_LATE');
      yield [
        'change',
        'INSERT INTO schedule_definitions VALUES($1,$2,$3,$4)',
        schedule.scheduleId,
        encoded,
        reference.confirmationHash,
        time
      ];
      yield [
        'change',
        "INSERT INTO schedule_occurrences VALUES($1,'confirmed',NULL,NULL,NULL)",
        schedule.scheduleId
      ];
    }
    return { fact: yield* boundScheduleEffects(db, reference) };
  }
  function* materializeScheduleEffects({
    reference,
    definition,
    snapshot,
    directory,
    reportFresh = false
  }: Materialization): Statements<ScheduleResult> {
    if (typeof reportFresh !== 'boolean') fail('INVALID_SCHEDULE_OBSERVATION');
    const fact = yield* boundScheduleEffects(db, reference);
    const prepared = prepareSchedule(fact.envelope.schedule, definition, snapshot);
    if (scheduleCanonical(prepared.reference) !== scheduleCanonical(reference))
      fail('SCHEDULE_BINDING_MISMATCH');
    if (fact.state !== 'confirmed') return { fact };
    const time = now(),
      due = Date.parse(fact.envelope.schedule.scheduledInstant);
    if (time < due) return { fact, extra: { state: 'not-due' } };
    if (time >= due + fact.envelope.schedule.maxLatenessMs) {
      yield [
        'change',
        "UPDATE schedule_occurrences SET state='missed',decided_at=$1 WHERE schedule_id=$2",
        time,
        reference.scheduleId
      ];
      return { fact: yield* boundScheduleEffects(db, reference) };
    }
    if (directory === undefined) return { fact, extra: { state: 'due' } };
    yield* insertRunEffects({
      runId: fact.runId,
      directory,
      definition: fact.envelope.definition,
      snapshot: fact.envelope.snapshot
    });
    yield [
      'change',
      "UPDATE schedule_occurrences SET state='materialized',run_id=$1,decided_at=$2,materialized_at=$2 WHERE schedule_id=$3",
      fact.runId,
      time,
      reference.scheduleId
    ];
    return {
      fact: yield* boundScheduleEffects(db, reference),
      extra: reportFresh ? { materializedNow: true } : undefined
    };
  }
  const knowledgeQueries = createSessionKnowledgeQueries({ db, transaction, writer });
  function validateChildOperationInput(parentClaim: Claim, input: ChildInput) {
    fields(input, ['call', 'childRunId', 'value'], [], 'INVALID_CHILD_OPERATION_REQUEST');
    fields(parentClaim, ['runId', 'owner', 'fence'], ['rootId'], 'INVALID_CHILD_OPERATION_REQUEST');
    if (
      !identifier(parentClaim.runId) ||
      !identifier(parentClaim.owner) ||
      !Number.isSafeInteger(parentClaim.fence) ||
      parentClaim.fence < 1
    )
      fail('INVALID_CHILD_OPERATION_REQUEST');
    const { call, childRunId, value } = input;
    fields(call, ['id', 'name', 'arguments'], [], 'INVALID_CHILD_OPERATION_REQUEST');
    if (
      !childOperationCallId(call.id) ||
      !identifier(childRunId) ||
      !['spawn_child', 'inspect_child', 'cancel_child'].includes(call.name) ||
      !object(call.arguments) ||
      !object(value)
    )
      fail('INVALID_CHILD_OPERATION_REQUEST');
    json(input, MAX_CHECKPOINT_JSON);
  }
  function* commitChildOperationEffects(
    parentClaim: Claim,
    input: ChildInput,
    parent: RunRow,
    child: RunRow,
    p: State,
    c: State,
    install?: () => void
  ): Statements<ChildFact | null> {
    const { call, childRunId, value } = input;
    if (
      parent.parent_run_id !== null ||
      parent.root_id !== parent.run_id ||
      child.parent_run_id !== parent.run_id ||
      child.root_id !== parent.root_id ||
      (parentClaim.rootId !== undefined && parentClaim.rootId !== parent.root_id)
    )
      fail('CHILD_OPERATION_SCOPE_MISMATCH');
    const old = yield* childOperationFactFromEffects(db, parent.run_id, call.id);
    if (old) {
      if (
        old.childRunId !== childRunId ||
        canonical(old.call) !== canonical(call) ||
        canonical(old.value) !== canonical(value)
      )
        fail('CHILD_OPERATION_CONFLICT');
      return old;
    }
    const snapshot = p.snapshot,
      current = snapshot.proposal?.calls?.[snapshot.cursor],
      calls =
        snapshot.messages?.flatMap((m) => m.calls ?? []).filter((x) => x.id === call.id) ?? [];
    if (
      snapshot.phase !== 'tool-dispatched' ||
      canonical(current) !== canonical(call) ||
      calls.length !== 1 ||
      canonical(calls[0]) !== canonical(call) ||
      snapshot.inFlight?.callId !== call.id ||
      snapshot.inFlight?.name !== call.name
    )
      fail('CHILD_OPERATION_CALL_MISMATCH');
    if (
      call.name === 'spawn_child'
        ? c.definition.config.taskId !== 'execution-' + digest(call.id).slice(0, 48)
        : call.arguments.childRunId !== childRunId
    )
      fail('CHILD_OPERATION_SCOPE_MISMATCH');
    const fact = {
      schemaVersion: 'child-operation-receipt@1',
      parentRunId: p.runId,
      rootId: p.rootId,
      callId: call.id,
      childRunId,
      call: structuredClone(call),
      requestHash: digest(canonical(call)),
      parentDefinitionHash: digest(canonical(p.definition)),
      childDefinitionHash: digest(canonical(c.definition)),
      value: structuredClone(value),
      valueHash: digest(canonical(value)),
      createdAt: now()
    };
    const encoded = json(fact, MAX_CHECKPOINT_JSON);
    install?.();
    const inserted = yield [
      'change',
      'INSERT INTO child_operation_receipts VALUES($1,$2,$3,$4)',
      p.runId,
      call.id,
      childRunId,
      encoded
    ];
    if (inserted !== 1 && inserted !== 1n) fail('CHILD_OPERATION_RECEIPT_NOT_WRITTEN');
    return yield* childOperationFactFromEffects(db, p.runId, call.id);
  }
  function validateChildCancellation(parent: RunRow, child: RunRow) {
    if (
      parent.parent_run_id !== null ||
      parent.root_id !== parent.run_id ||
      child.parent_run_id !== parent.run_id ||
      child.root_id !== parent.root_id
    )
      fail('CHILD_CANCEL_SCOPE_MISMATCH');
  }
  function validateChildReadClaim(token: Claim) {
    if (
      !object(token) ||
      !identifier(token.runId) ||
      !identifier(token.owner) ||
      !Number.isSafeInteger(token.fence) ||
      token.fence < 1
    )
      fail('INVALID_CLAIM');
  }
  function validateDeliveryClaim(token: Claim) {
    if (
      !object(token) ||
      !identifier(token.runId) ||
      !identifier(token.owner) ||
      !Number.isSafeInteger(token.fence) ||
      token.fence < 1
    )
      fail('INVALID_CLAIM');
  }
  function applyAsyncKnowledgeQuery(token: Claim, effect: (row: RunRow) => Statements<unknown>) {
    validateDeliveryClaim(token);
    return withClaimedPostgresWriter(token.runId, token.owner, token.fence, true, (tx: Tx, row) =>
      runSessionEffectsAsync(tx, effect(row))
    );
  }
  const store = {
    ...(postgres ? { checkpointAccess: 'postgres-async@1' } : {}),
    dispatchKnowledgeQuery: (token: Claim, callId: string, stage: string) =>
      knowledgeQueries.dispatch(token, callId, stage),
    completeKnowledgeQuery: (token: Claim, callId: string, encoded: unknown) =>
      knowledgeQueries.complete(token, callId, encoded),
    knowledgeQueryEffect(runId: string, callId: string) {
      return transaction(() => knowledgeQueries.read(runId, callId));
    },
    knowledgeQueryBudget(runId: string) {
      return transaction(() => knowledgeQueries.budget(runId));
    },
    ...(postgres && dynamicKnowledge
      ? {
          inspectKnowledgeQueriesAsync(runId: string) {
            return withExistingPostgresRun(
              runId,
              async (tx: Tx, row) => ({
                run: await asyncView(tx, row),
                budget: await runSessionEffectsAsync(
                  tx,
                  readKnowledgeQueryBudgetEffects(db, runId) as Statements<KnowledgeBudget | null>
                )
              }),
              true
            );
          },
          knowledgeQueryEffectAsync(runId: string, callId: string) {
            return withPostgresSessionOperation(true, (tx: Tx) =>
              runSessionEffectsAsync(
                tx,
                readKnowledgeQueryReceiptEffects(db, runId, callId) as Statements<unknown>
              )
            );
          },
          ...(readOnly
            ? {}
            : {
                dispatchKnowledgeQueryAsync(token: Claim, callId: string, stage: string) {
                  return applyAsyncKnowledgeQuery(
                    token,
                    (row) =>
                      dispatchKnowledgeQueryEffects(db, row, callId, stage) as Statements<unknown>
                  );
                },
                completeKnowledgeQueryAsync(token: Claim, callId: string, encoded: unknown) {
                  return applyAsyncKnowledgeQuery(
                    token,
                    (row) =>
                      completeKnowledgeQueryEffects(db, row, callId, encoded) as Statements<unknown>
                  );
                }
              })
        }
      : {}),
    validateCheckpoint(snapshot: Checkpoint) {
      encodeCheckpoint(snapshot);
      return true;
    },
    confirmSchedule(input: Confirmation) {
      return applyScheduleSync(confirmScheduleEffects(prepareConfirmation(input)));
    },
    inspectSchedule(reference: ScheduleReference) {
      return transaction(() => scheduleView(boundSchedule(reference)));
    },
    materializeSchedule(input: Materialization) {
      return applyScheduleSync(materializeScheduleEffects(input));
    },
    ...(postgres && scheduled
      ? {
          confirmScheduleAsync(input: Confirmation) {
            return applyScheduleAsync(confirmScheduleEffects(prepareConfirmation(input)));
          },
          inspectScheduleAsync(reference: ScheduleReference) {
            return withPostgresSessionOperation(true, async (tx: Tx) =>
              scheduleViewAsync(
                tx,
                await runSessionEffectsAsync(tx, boundScheduleEffects(db, reference))
              )
            );
          },
          async materializeScheduleAsync(input: Materialization) {
            const result = await applyScheduleAsync(materializeScheduleEffects(input));
            if (result.materializedNow === true) {
              if (result.runId === null) fail('SCHEDULE_WORKER_PROFILE_REQUIRED');
              freshScheduleReferences!.set(result.runId, structuredClone(result.reference));
            }
            return result;
          },
          async selectManualScheduledWorkAsync(runId: string, reference: ScheduleReference) {
            if (readOnly) fail('SESSION_READ_ONLY');
            await withExistingPostgresRun(
              runId,
              async (tx: Tx, row) => {
                const fact = await runSessionEffectsAsync(tx, boundScheduleEffects(db, reference));
                if (fact.materializedRunId !== row.run_id) fail('SCHEDULE_BINDING_MISMATCH');
                if (row.status === 'active') await assertScheduledWorkRun(tx, row, reference);
              },
              true
            );
            manualScheduleReferences!.set(runId, structuredClone(reference));
          }
        }
      : {}),
    cancelSchedule(reference: ScheduleReference, { revoke = false } = {}) {
      if (typeof revoke !== 'boolean') fail('INVALID_SCHEDULE');
      return transaction(() =>
        scheduleView(runSessionEffectsSync(db, cancelScheduleEffects(db, reference, revoke)))
      );
    },

    initializeDocumentLibrary(manifests: Manifest[]) {
      return transaction(() =>
        runSessionEffectsSync(db, initializeDocumentLibraryEffects(db, manifests))
      );
    },
    protectedDependencies(runId: string) {
      return transaction(() => {
        if (!protectedProfile) fail('DOCUMENT_PROFILE_REQUIRED');
        return structuredClone(currentDependencies(getRun(runId)));
      });
    },
    verifyProtectedQueryResult(runId: string, call: Call, value: unknown) {
      if (!protectedProfile) fail('DOCUMENT_PROFILE_REQUIRED');
      return transaction(() =>
        runSessionEffectsSync(db, verifyProtectedQueryResultEffects(db, getRun(runId), call, value))
      );
    },
    readProtectedOutput(runId: string, request: OutputRead, proof: ReadProof) {
      if (!protectedProfile) fail('DOCUMENT_PROFILE_REQUIRED');
      return transaction(() =>
        runSessionEffectsSync(db, readProtectedOutputEffects(db, getRun(runId), request, proof))
      );
    },
    listProtectedOutputs(runId: string) {
      return transaction(() => {
        if (!protectedProfile) fail('DOCUMENT_PROFILE_REQUIRED');
        return protectedOutputList(registeredOutput(getRun(runId)));
      });
    },
    protectedOutput(runId: string) {
      return transaction(() => {
        if (!protectedProfile) fail('DOCUMENT_PROFILE_REQUIRED');
        return registeredOutput(getRun(runId));
      });
    },
    consumeProtectedSource(runId: string, source: Source, resultRef: string) {
      if (!protectedProfile) fail('DOCUMENT_PROFILE_REQUIRED');
      return transaction(() =>
        runSessionEffectsSync(
          db,
          consumeProtectedSourceEffects(db, getRun(runId), source, resultRef)
        )
      );
    },
    documentAuthority() {
      return transaction(() => {
        if (!protectedProfile) fail('DOCUMENT_PROFILE_REQUIRED');
        return authorityFrom(db);
      });
    },
    revokeDocument(input: {
      documentId: string;
      authorityId: string;
      libraryId: string;
      expectedRevision: number;
    }) {
      return transaction(() => runSessionEffectsSync(db, revokeDocumentEffects(db, input)));
    },

    ...protectedAsyncReads,
    ...(postgres !== undefined && protectedProfile && !readOnly
      ? {
          documentAuthorityAsync() {
            return withPostgresSessionOperation(true, (tx: Tx) =>
              runSessionEffectsAsync(tx, authorityFromEffects())
            );
          },
          initializeDocumentLibraryAsync(manifests: Manifest[]) {
            return withPostgresSessionOperation(false, (tx: Tx) =>
              runSessionEffectsAsync(tx, initializeDocumentLibraryEffects(db, manifests))
            );
          },
          revokeDocumentAsync(input: {
            documentId: string;
            authorityId: string;
            libraryId: string;
            expectedRevision: number;
          }) {
            return withPostgresSessionOperation(false, (tx: Tx) =>
              runSessionEffectsAsync(tx, revokeDocumentEffects(db, input))
            );
          }
        }
      : {}),
    directory,
    leaseMs,
    schemaVersion: scheduled
      ? 5
      : protectedProfile
        ? 4
        : interaction
          ? 6
          : ordinary
            ? 3
            : dynamicKnowledge
              ? 7
              : 2,
    create(input: NewRun) {
      if (scheduled) fail('SCHEDULE_MATERIALIZATION_REQUIRED');
      return transaction(() => insertRun(input));
    },
    inspect(runId: string) {
      return observe(() => view(getRun(runId)));
    },
    ...(postgres
      ? {
          inspectAsync(runId: string) {
            return withExistingPostgresRun(runId, asyncView, true);
          },
          inspectWorkerCompletionAsync(runId: string, includePublication: boolean) {
            return withExistingPostgresRun(
              runId,
              async (tx: Tx, row) => {
                const run = await asyncView(tx, row);
                const values = includePublication ? await publicationFactsAsync(tx, row, run) : [];
                return { run, publication: values.at(-1)?.receipt ?? null };
              },
              true
            );
          },
          inspectAdmissionPairAsync(parentId: string, childId: string) {
            return withExistingPostgresRun<readonly [State, State]>(
              parentId,
              async (tx: Tx, row) => {
                const parent = await asyncView(tx, row);
                if (childId === parentId) return [parent, parent];
                const child = await runSessionEffectsAsync(tx, getRunEffects(childId));
                return [parent, await asyncView(tx, child)];
              },
              true
            );
          },
          createAsync(input: NewRun) {
            if (scheduled) fail('SCHEDULE_MATERIALIZATION_REQUIRED');
            // A child shares its parent's Session turn through its COMMIT.
            return withPostgresDispatchSessionTurn(postgres, () =>
              withPostgresSessionOperation(false, async (tx: Tx) => {
                const row = await runSessionEffectsAsync(tx, insertRunEffects(input));
                return asyncView(tx, row);
              })
            );
          }
        }
      : {}),
    researchDeliveryParts(runId: string) {
      return observe(() => readResearchDeliveryParts(db, getRun(runId)));
    },
    ...(postgres && !scheduled && !protectedProfile && !dynamicKnowledge
      ? {
          readResearchDeliveryContextAsync(runId: string) {
            return withExistingPostgresRun(
              runId,
              async (tx: Tx, row) => ({
                run: await asyncView(tx, row),
                parts: await runSessionEffectsAsync(tx, readResearchDeliveryPartsEffects(db, row))
              }),
              true
            );
          },
          ...(!readOnly
            ? {
                commitResearchDeliveryPartAsync(token: Claim, call: Call) {
                  validateDeliveryClaim(token);
                  return withClaimedPostgresWriter(
                    token.runId,
                    token.owner,
                    token.fence,
                    true,
                    (tx: Tx, row) =>
                      runSessionEffectsAsync(
                        tx,
                        appendResearchDeliveryPartEffects(db, row, call) as Statements<unknown>
                      )
                  );
                }
              }
            : {})
        }
      : {}),
    commitResearchDeliveryPart(token: Claim, call: Call) {
      return transaction(() => {
        validateDeliveryClaim(token);
        const row = writer(token.runId, token.owner, token.fence);
        return appendResearchDeliveryPart(db, row, call);
      });
    },
    readClaim(token: Claim) {
      return transaction(() => {
        if (
          !object(token) ||
          !identifier(token.runId) ||
          !identifier(token.owner) ||
          !Number.isSafeInteger(token.fence) ||
          token.fence < 1
        )
          fail('INVALID_CLAIM');
        return view(writer(token.runId, token.owner, token.fence));
      });
    },
    response(runId: string, questionId: string) {
      responseId(questionId);
      return transaction(() => {
        const row = getRun(runId);
        const fact = interaction
          ? interactionFacts(row).find((f) => f.questionId === questionId)
          : responseFacts(row);
        if (!fact || fact.questionId !== questionId) fail('UNKNOWN_QUESTION');
        return structuredClone(fact);
      });
    },
    responseHistory(runId: string) {
      return transaction(() => {
        const row = getRun(runId),
          state = view(row);
        return displayResponseHistory(
          runSessionEffectsSync(db, responseHistoryEffects(row, state)),
          state
        );
      });
    },
    ...(postgres && ordinary
      ? {
          responseHistoryAsync(runId: string) {
            return withExistingPostgresRun(
              runId,
              async (tx: Tx, row) => {
                const state = await asyncView(tx, row);
                return displayResponseHistory(
                  await runSessionEffectsAsync(tx, responseHistoryEffects(row, state)),
                  state
                );
              },
              true
            );
          },
          confirmResponseAsync(runId: string, call: Call, result: unknown) {
            return withExistingPostgresRun(
              runId,
              async (tx: Tx, row) => {
                const state = await asyncView(tx, row);
                const facts = await runSessionEffectsAsync(tx, responseHistoryEffects(row, state));
                return confirmResponseFact(facts, call, result);
              },
              true
            );
          }
        }
      : {}),
    responseStatus(runId: string) {
      return transaction(() => {
        const row = getRun(runId),
          state = view(row),
          fact = responseFacts(row, state);
        if (!fact) return null;
        const reason =
          state.status !== 'active'
            ? state.status
            : state.rootStatus !== 'active'
              ? state.rootStatus
              : now() >= fact.deadlineAt
                ? 'deadline-expired'
                : null;
        return {
          runId,
          rootId: fact.rootId,
          questionId: fact.questionId,
          callId: fact.call.id,
          deadlineAt: fact.deadlineAt,
          questionHash: fact.questionHash,
          responseId: fact.receipt?.responseId ?? null,
          responseHash: fact.receipt?.responseHash ?? null,
          receivedAt: fact.receipt?.receivedAt ?? null,
          adoptedAt: fact.adoption?.adoptedAt ?? null,
          checkpointHash: fact.adoption?.checkpointHash ?? null,
          status: fact.adoption
            ? 'adopted'
            : fact.receipt
              ? 'received-not-adopted'
              : 'awaiting-response',
          reason
        };
      });
    },
    receiveResponse(input: ResponseInput) {
      validateResponseInput(input);
      return transaction(() => {
        const existing = runSessionEffectsSync(db, responseReuseEffects(input));
        const row = getRun(input.runId);
        return runSessionEffectsSync(db, receiveResponseEffects(row, view(row), input, existing));
      });
    },
    confirmResponse(runId: string, call: Call, result: unknown) {
      return transaction(() => {
        const row = getRun(runId);
        return confirmResponseFact(
          runSessionEffectsSync(db, responseHistoryEffects(row, view(row))),
          call,
          result
        );
      });
    },
    publication(runId: string, revision?: number) {
      if (
        revision !== undefined &&
        (!Number.isSafeInteger(revision) || revision < 1 || revision > 3)
      )
        fail('INVALID_PUBLICATION_REVISION');
      return observe(() => {
        const values = publicationFacts(getRun(runId));
        return structuredClone(
          revision === undefined
            ? (values.at(-1) ?? null)
            : (values.find((value) => value.receipt.revision === revision) ?? null)
        );
      });
    },
    publicationRevisions(runId: string) {
      return observe(() => structuredClone(publicationFacts(getRun(runId))));
    },
    publicationEvent(runId: string) {
      return observe(() => {
        const value = publicationFacts(getRun(runId)).at(-1);
        return value ? committedPublicationEvent(value) : null;
      });
    },
    confirmPublication(receipt: Receipt) {
      const identity = validatePublicationReceipt(receipt);
      return transaction(() =>
        matchPublication(identity, publicationFacts(getRun(identity.runId)))
      );
    },
    ...(postgres !== undefined && (!scheduled || !readOnly) ? { confirmPublicationAsync } : {}),
    ...(postgres
      ? {
          publicationRevisionsAsync(runId: string) {
            return withExistingPostgresRun(
              runId,
              async (tx: Tx, row) => publicationFactsAsync(tx, row, await asyncView(tx, row)),
              true
            );
          },
          async publicationAsync(runId: string, revision?: number) {
            if (
              revision !== undefined &&
              (!Number.isSafeInteger(revision) || revision < 1 || revision > 3)
            )
              fail('INVALID_PUBLICATION_REVISION');
            const versions: Published[] = await store.publicationRevisionsAsync!(runId);
            return revision === undefined
              ? (versions.at(-1) ?? null)
              : (versions.find((v) => v.receipt.revision === revision) ?? null);
          },
          async publicationEventAsync(runId: string) {
            const latest = await store.publicationAsync!(runId);
            return latest ? committedPublicationEvent(latest) : null;
          }
        }
      : {}),
    listChildren(parentRunId: string) {
      return transaction(() => {
        getRun(parentRunId);
        const rows = db.rows(
          'SELECT * FROM runs WHERE parent_run_id=$1 ORDER BY created_at,run_id',
          parentRunId
        );
        if (rows.length > 64) fail('CHILD_LIMIT');
        return rows.map(view);
      });
    },
    findChild(parentRunId: string, taskId: string) {
      if (!identifier(taskId)) fail('INVALID_TASK_ID');
      return transaction(() => {
        getRun(parentRunId);
        const children = db.rows('SELECT * FROM runs WHERE parent_run_id=$1', parentRunId);
        if (children.length > 64) fail('CHILD_LIMIT');
        const matches = children.filter(
          (row) => parsed<Definition>(row.definition, 65536).config.taskId === taskId
        );
        if (matches.length > 1) fail('CORRUPT_CHILD_RELATION');
        return matches.length ? view(matches[0]) : null;
      });
    },
    childOperation(parentRunId: string, callId: string) {
      return transaction(() => {
        getRun(parentRunId);
        if (!childOperationCallId(callId)) fail('INVALID_CHILD_OPERATION_REQUEST');
        return childOperationFactFrom(db, parentRunId, callId);
      });
    },
    commitChildOperation(parentClaim: Claim, input: ChildInput) {
      return transaction(() => {
        validateChildOperationInput(parentClaim, input);
        const parent = writer(parentClaim.runId, parentClaim.owner, parentClaim.fence);
        const child = getRun(input.childRunId);
        return runSessionEffectsSync(
          db,
          commitChildOperationEffects(
            parentClaim,
            input,
            parent,
            child,
            view(parent),
            view(child),
            () => {
              if (!hasChildOperationTable(db)) db.exec!(childOperationSchema);
            }
          )
        );
      });
    },
    ...(postgres && !scheduled && !protectedProfile && !dynamicKnowledge
      ? {
          listChildrenAsync(parentRunId: string) {
            return withExistingPostgresRun(
              parentRunId,
              async (tx: Tx) => {
                const rows = (
                  await tx.query(
                    'SELECT * FROM runs WHERE parent_run_id=$1 ORDER BY created_at,run_id LIMIT 65',
                    [parentRunId]
                  )
                ).rows;
                if (rows.length > 64) fail('CHILD_LIMIT');
                const children = [];
                for (const row of rows) children.push(await asyncView(tx, row));
                return children;
              },
              true
            );
          },
          readChildParentContextAsync(parentRunId: string) {
            return withExistingPostgresRun(
              parentRunId,
              async (tx: Tx, parent) => {
                const rows = (
                  await tx.query(
                    'SELECT * FROM runs WHERE parent_run_id=$1 ORDER BY created_at,run_id LIMIT 65',
                    [parentRunId]
                  )
                ).rows;
                if (rows.length > 64) fail('CHILD_LIMIT');
                const children = [];
                for (const row of rows) children.push(await asyncView(tx, row));
                return { parent: await asyncView(tx, parent), children };
              },
              true
            );
          },
          childOperationAsync(parentRunId: string, callId: string) {
            if (!childOperationCallId(callId)) fail('INVALID_CHILD_OPERATION_REQUEST');
            return withExistingPostgresRun(
              parentRunId,
              (tx: Tx) =>
                runSessionEffectsAsync(tx, childOperationFactFromEffects(db, parentRunId, callId)),
              true
            );
          },
          ...(!readOnly
            ? {
                readChildParentClaimAsync(token: Claim) {
                  validateChildReadClaim(token);
                  return withClaimedPostgresWriter(
                    token.runId,
                    token.owner,
                    token.fence,
                    true,
                    asyncView
                  );
                },
                commitChildOperationAsync(parentClaim: Claim, input: ChildInput) {
                  validateChildOperationInput(parentClaim, input);
                  return withClaimedPostgresWriter(
                    parentClaim.runId,
                    parentClaim.owner,
                    parentClaim.fence,
                    true,
                    async (tx: Tx, parent) => {
                      if (!hasChildOperationTable(db)) fail('POSTGRES_RUNTIME_SCHEMA');
                      const child = await runSessionEffectsAsync(
                        tx,
                        getRunEffects(input.childRunId)
                      );
                      return runSessionEffectsAsync(
                        tx,
                        commitChildOperationEffects(
                          parentClaim,
                          input,
                          parent,
                          child,
                          await asyncView(tx, parent),
                          await asyncView(tx, child)
                        )
                      );
                    }
                  );
                },
                cancelChildAsync(parentRunId: string, childRunId: string, token?: Claim) {
                  if (token !== undefined) {
                    validateChildReadClaim(token);
                    if (token.runId !== parentRunId) fail('CHILD_CANCEL_SCOPE_MISMATCH');
                  }
                  return withExistingPostgresRun(parentRunId, async (tx: Tx, parent) => {
                    const child = await runSessionEffectsAsync(tx, getRunEffects(childRunId));
                    validateChildCancellation(parent, child);
                    await asyncView(tx, parent);
                    const childState = await asyncView(tx, child);
                    if (child.status !== 'active') return childState;
                    const root = (
                      await tx.query('SELECT * FROM roots WHERE root_id=$1', [parent.root_id])
                    ).rows[0];
                    if (token) checkWriter(parent, root, token.owner, token.fence);
                    else active(parent, root ?? null);
                    const [saved] = (
                      await tx.query(
                        "UPDATE runs SET snapshot=$1,status='cancelled',owner=NULL,lease_until=0 WHERE run_id=$2 RETURNING *",
                        [cancelledCheckpointBytes(child.snapshot), childRunId]
                      )
                    ).rows;
                    return asyncView(tx, saved);
                  });
                }
              }
            : {})
        }
      : {}),
    controlFact(runId: string) {
      return transaction(() => {
        getRun(runId);
        return controlFactFrom(db, runId);
      });
    },
    ...(postgres
      ? {
          controlFactAsync(runId: string) {
            return withExistingPostgresRun(
              runId,
              (tx: Tx) => runSessionEffectsAsync(tx, controlFactFromEffects(db, runId)),
              true
            );
          },
          ...(!readOnly
            ? {
                revokeAsync: (runId: string, options: ControlOptions) =>
                  controlRunAsync(runId, options, 'revoke'),
                prepareContinuationAsync: (runId: string, options: ControlOptions) =>
                  controlRunAsync(runId, options, 'continuation-handoff')
              }
            : {})
        }
      : {}),
    revoke(runId: string, options: ControlOptions) {
      return controlRun(runId, options, 'revoke');
    },
    prepareContinuation(runId: string, options: ControlOptions) {
      return controlRun(runId, options, 'continuation-handoff');
    },
    // Explicit operator control of one direct Child. Root cancellation remains separate.
    // Fence revocation and unknown-dispatch retention use the original Session owner.
    cancelChild(parentRunId: string, childRunId: string) {
      return transaction(() => {
        const parent = getRun(parentRunId),
          child = getRun(childRunId);
        validateChildCancellation(parent, child);
        view(parent);
        view(child);
        if (child.status !== 'active') return view(child);
        active(parent);
        const snapshot = cancelledCheckpointBytes(child.snapshot);
        db.change(
          "UPDATE runs SET snapshot=$1,status='cancelled',owner=NULL,lease_until=0 WHERE run_id=$2",
          snapshot,
          childRunId
        );
        return view(getRun(childRunId));
      });
    },
    cancel(runId: string) {
      return transaction(() =>
        view(cancelSessionRunSync(db, runId, cancelledCheckpointBytes, identifier))
      );
    },
    ...(postgres && !scheduled && !readOnly
      ? {
          cancelAsync(runId: string) {
            return withPostgresSessionOperation(false, async (tx: Tx) =>
              asyncView(
                tx,
                await cancelSessionRunAsync(tx, runId, cancelledCheckpointBytes, identifier)
              )
            );
          }
        }
      : {}),
    claim(runId: string, owner: string) {
      if (!identifier(owner)) fail('INVALID_OWNER');
      const initial = transaction(() => {
        const row = getRun(runId);
        active(row);
        view(row);
        const time = now();
        if (row.owner !== null && row.lease_until > time) fail('LEASE_BUSY');
        db.change(
          'UPDATE runs SET owner=$1,fence=fence+1,lease_until=$2 WHERE run_id=$3',
          owner,
          time + leaseMs,
          runId
        );
        return view(getRun(runId));
      });
      return claimHandles.make(runId, owner, initial);
    },
    ...(postgres !== undefined && !readOnly
      ? {
          claimAsync(runId: string, owner: string) {
            return claimPostgresRun(runId, owner);
          },
          ...(scheduled
            ? {
                async claimFreshScheduleAsync(runId: string, owner: string) {
                  const reference = freshScheduleReferences!.get(runId);
                  if (!reference) fail('SCHEDULE_FRESH_WORKER_REQUIRED');
                  return claimPostgresRun(runId, owner, { reference, fresh: true });
                },
                async claimScheduledWorkAsync(runId: string, owner: string) {
                  const reference = manualScheduleReferences!.get(runId);
                  return reference
                    ? claimPostgresRun(runId, owner, { reference, fresh: false })
                    : store.claimFreshScheduleAsync!(runId, owner);
                }
              }
            : {})
        }
      : {}),
    close() {
      if (!closed) {
        db.close();
        closed = true;
      }
    }
  };
  async function claimPostgresRun(
    runId: string,
    owner: string,
    scheduleWork?: { reference: ScheduleReference; fresh: boolean }
  ) {
    if (!identifier(owner)) fail('INVALID_OWNER');
    const reference = scheduleWork?.reference;
    const initial = await withExistingPostgresRun(runId, async (tx: Tx, row) => {
      const root = (await tx.query('SELECT * FROM roots WHERE root_id=$1', [row.root_id])).rows[0];
      active(row, root ?? null);
      const current = await asyncView(tx, row);
      if (reference) {
        await assertScheduledWorkRun(tx, row, reference);
        if (
          scheduleWork.fresh &&
          (current.fence !== 0 ||
            current.owner !== null ||
            current.snapshot.phase !== 'ready' ||
            current.rootUsage.model !== 0 ||
            current.rootUsage.tool !== 0)
        )
          fail('SCHEDULE_FRESH_WORKER_REQUIRED');
      }
      const time = now();
      if (row.owner !== null && row.lease_until > time) fail('LEASE_BUSY');
      const [claimed] = (
        await tx.query(
          'UPDATE runs SET owner=$1,fence=fence+1,lease_until=$2 WHERE run_id=$3 RETURNING *',
          [owner, time + leaseMs, runId]
        )
      ).rows;
      return await asyncView(tx, claimed);
    });
    return claimHandles.make(runId, owner, initial, reference);
  }
  // Mint both claim handles from an acknowledged transaction, never from caller-provided state.
  const claimHandles = {
    make(runId: string, owner: string, initial: State, scheduleReference?: ScheduleReference) {
      const { rootId, fence } = initial;
      // A witness binds the exact first INSERT attempt to the original claim.
      // It is never a receipt on its own. The native path may retain it after
      // a COMMIT with unknown outcome, then prove it in a fresh snapshot.
      let initialPublicationAck: Witness | undefined;
      function publicationWitness(
        row: RunRow,
        prepared: Prepared,
        result: CommitResult,
        readView: () => State,
        native = false
      ) {
        if (
          !result.idempotent &&
          result.receipt.revision === 1 &&
          !scheduled &&
          !protectedProfile
        ) {
          const { definition, snapshot } = readView();
          if (
            (!ordinary ||
              (hasOwnerClarification(definition.bindings) &&
                snapshot.responseQuestion === undefined)) &&
            (!definition.config.requireReport || (native && Boolean(snapshot.host?.receipt))) &&
            definition.config.reportDelivery === undefined &&
            !definition.bindings.adapters.some(
              (binding) =>
                ['serial-child-execution', 'async-child-execution'].includes(binding.id) ||
                (native && ['serial-source-check', 'serial-child-method'].includes(binding.id))
            ) &&
            snapshot.phase === 'proposal-sealed' &&
            snapshot.proposal?.kind === 'final' &&
            snapshot.proposal.text === prepared.content.text &&
            !prepared.content.assessment &&
            snapshot.gatewayOutcome === 'settled' &&
            !snapshot.inFlight &&
            !snapshot.unknownEffects.length &&
            !snapshot.partialEffects.length
          ) {
            return {
              prepared: canonical(prepared),
              snapshot: row.snapshot,
              definition: row.definition,
              receipt: structuredClone(result.receipt)
            };
          }
        }
      }
      function confirmPublicationWitness(
        witness: Witness,
        prepared: Prepared,
        values: Published[]
      ) {
        const saved = values[0];
        if (
          values.length !== 1 ||
          canonical(saved.receipt) !== canonical(witness.receipt) ||
          canonical(saved.content) !== canonical(prepared.content)
        )
          return null;
        return {
          kind: 'same-fence-initial-publication-committed',
          receipt: structuredClone(saved.receipt)
        };
      }
      function terminalFinishCandidate(expected: Checkpoint) {
        // A terminal row is no longer an active claim; finish retains the
        // fence while clearing owner/lease. Only the existing receipt policy
        // can reconcile a failed final acknowledgement.
        if (
          scheduled ||
          protectedProfile ||
          (ordinary &&
            (!hasOwnerClarification(initial.definition.bindings) ||
              expected?.responseQuestion !== undefined)) ||
          expected?.phase !== 'terminal' ||
          expected.status !== 'completed' ||
          expected.gatewayOutcome !== 'settled' ||
          expected.inFlight ||
          expected.unknownEffects?.length ||
          expected.partialEffects?.length ||
          expected.cleanup?.effectsStopped === false ||
          expected.outcome?.cleanup?.effectsStopped === false ||
          !expected.publication
        )
          return false;
        encodeCheckpoint(expected, true);
        return true;
      }
      function matchesTerminalFinish(row: RunRow, state: State, expected: Checkpoint) {
        return (
          row.parent_run_id === null &&
          runId === rootId &&
          state.rootId === rootId &&
          state.fence === fence &&
          state.owner === null &&
          state.leaseUntil === 0 &&
          state.status === 'completed' &&
          state.rootStatus === 'completed' &&
          state.definition.config.reportDelivery === undefined &&
          canonical(state.definition) === canonical(initial.definition) &&
          canonical(state.snapshot) === canonical(expected)
        );
      }
      function terminalFinishProof(saved: Published | undefined, expected: Checkpoint) {
        if (
          !saved ||
          canonical(saved.receipt) !== canonical(expected.publication) ||
          canonical(saved.receipt) !== canonical(expected.outcome?.publication) ||
          saved.content.text !== expected.answer ||
          saved.content.text !== expected.outcome?.answer
        )
          return null;
        return { kind: 'same-fence-finish-committed', status: 'completed' };
      }
      const requireUnmeteredDispatch = (
        row: RunRow,
        { definition, snapshot: prior }: Pick<State, 'definition' | 'snapshot'>,
        snapshot: Checkpoint
      ) => {
        const call = prior.proposal?.calls?.[prior.cursor]!,
          effect = snapshot.inFlight;
        if (
          row.parent_run_id !== null ||
          (definition.config.researchControl !== RESEARCH_CONTROL &&
            definition.config.dailyBriefBudget !== DAILY_BRIEF_BUDGET) ||
          !requirePolicy('../research-project/budget-policy.mts').omitsToolDebit(
            true,
            call?.name,
            effect?.name
          ) ||
          !definition.config.allowedTools!.includes(call.name) ||
          !['proposal-sealed', 'result-consumed'].includes(prior.phase) ||
          snapshot.phase !== 'tool-dispatched' ||
          canonical(snapshot.proposal) !== canonical(prior.proposal) ||
          snapshot.cursor !== prior.cursor ||
          snapshot.rounds !== prior.rounds ||
          snapshot.toolsDispatched !== prior.toolsDispatched ||
          effect?.callId !== call.id ||
          effect?.name !== call.name ||
          canonical(effect.effective) !== canonical(call)
        )
          fail('UNMETERED_TOOL_DISPATCH_MISMATCH');
      };
      const requireReservationBudget = (
        root: RunRoot,
        kind: BudgetKind,
        snapshot: Checkpoint | undefined,
        readDefinition: () => Definition
      ) => {
        const preserveMain =
          kind === 'model' &&
          snapshot?.purpose === 'compaction' &&
          readDefinition().config.workingInput?.compaction?.version ===
            'gateway-history-compaction@3';
        if (
          root[(kind + '_used') as 'tool_used' | 'model_used'] + (preserveMain ? 1 : 0) >=
          root[(kind + '_limit') as 'tool_limit' | 'model_limit']
        )
          fail('ROOT_BUDGET_EXHAUSTED');
      };
      function* assertProtectedReservationEffects(
        row: RunRow,
        kind: BudgetKind,
        snapshot: Checkpoint | undefined
      ): Statements<void> {
        if (protectedProfile) {
          const dependencies = yield* currentDependenciesEffects(db, row);
          if (kind === 'tool') {
            const persisted = parsed<Checkpoint>(row.snapshot, MAX_CHECKPOINT_JSON),
              call = persisted.proposal?.calls?.[persisted.cursor],
              incoming = snapshot?.proposal?.calls?.[snapshot?.cursor];
            if (
              !['proposal-sealed', 'result-consumed'].includes(persisted.phase) ||
              snapshot?.phase !== 'tool-dispatched' ||
              snapshot.cursor !== persisted.cursor ||
              !call ||
              canonical(incoming) !== canonical(call) ||
              canonical(snapshot.proposal) !== canonical(persisted.proposal)
            )
              fail('PROTECTED_DISPATCH_MISMATCH');
            const { definition } = yield* protectedScopeEffects(row);
            if (
              definition.config.allowedTools &&
              !definition.config.allowedTools.includes(call.name)
            )
              fail('PROTECTED_SCOPE_MISMATCH');
            if (call.name === 'read_page') {
              const grant = yield* grantFromEffects(db, call.arguments?.documentId!);
              if (!definition.config.allowedDocuments!.includes(grant.document_id))
                fail('PROTECTED_SCOPE_MISMATCH');
              if (grant.status !== 'allowed') fail('DOCUMENT_REVOKED');
            } else if (call.name === 'read_result') {
              if (!dependencies.some((d) => d.resultRef === call.arguments?.resultRef))
                fail('PROTECTED_SOURCE_UNBOUND');
            } else if (call.name === 'create_csv') {
              if (!dependencies.length) fail('PROTECTED_DEPENDENCY_REQUIRED');
              fields(call.arguments, ['rows'], [], 'PROTECTED_CSV_SCOPE');
            } else if (call.name === 'search_pages') {
              fields(call.arguments, ['query'], [], 'INVALID_PROTECTED_QUERY');
              queryHash(call.arguments.query);
            } else if (call.name !== 'save_report') fail('PROTECTED_TOOL_UNSUPPORTED');
          }
        }
      }
      const reserve = (kind: BudgetKind, snapshot?: Checkpoint | undefined) => {
        if (!['model', 'tool'].includes(kind)) fail('INVALID_BUDGET_KIND');
        const encoded = snapshot === undefined ? undefined : encodeCheckpoint(snapshot);
        return transaction(() => {
          const row = writer(runId, owner, fence);
          runSessionEffectsSync(db, assertProtectedReservationEffects(row, kind, snapshot));
          const root = getRoot(row.root_id);
          requireReservationBudget(root, kind, snapshot, () => view(row).definition);
          db.change(`UPDATE roots SET ${kind}_used=${kind}_used+1 WHERE root_id=$1`, rootId);
          if (encoded !== undefined)
            db.change('UPDATE runs SET snapshot=$1 WHERE run_id=$2', encoded, runId);
          if (kind === 'tool' && dynamicKnowledge) {
            const saved = parsed<Checkpoint>(getRun(runId).snapshot, MAX_CHECKPOINT_JSON),
              call = saved.proposal?.calls?.[saved.cursor];
            if (saved.phase === 'tool-dispatched' && call?.name === 'knowledge_query')
              knowledgeQueries.reserve({ runId, owner, fence }, call);
          }
          return view(getRun(runId));
        });
      };
      function validateProposalGroupRejection(row: RunRow, snapshot: Checkpoint) {
        const prior = parsed<Checkpoint>(row.snapshot, MAX_CHECKPOINT_JSON),
          calls = prior.proposal?.calls,
          sha = (v: unknown) => createHash('sha256').update(canonical(v)).digest('hex');
        if (
          prior.phase !== 'proposal-sealed' ||
          prior.cursor !== 0 ||
          !Array.isArray(calls) ||
          calls.length < 2 ||
          prior.inFlight ||
          prior.unknownEffects.length ||
          prior.partialEffects.length ||
          prior.gatewayOutcome !== 'settled' ||
          snapshot.phase !== 'result-consumed' ||
          snapshot.cursor !== calls.length ||
          snapshot.result !== null ||
          snapshot.inFlight !== null ||
          canonical(snapshot.proposal) !== canonical(prior.proposal) ||
          canonical(snapshot.host) !== canonical(prior.host) ||
          snapshot.toolsDispatched !== prior.toolsDispatched ||
          snapshot.rounds !== prior.rounds ||
          snapshot.corrections !== 1 ||
          snapshot.failureCode !== ((prior.corrections ?? 0) >= 1 ? 'CORRECTION_LIMIT' : null)
        )
          fail('GROUP_REFUSAL_TRANSITION');
        if (
          canonical(snapshot.messages.slice(0, prior.messages.length)) !==
            canonical(prior.messages) ||
          snapshot.messages.length !== prior.messages.length + calls.length ||
          canonical(snapshot.usedIds) !==
            canonical([...prior.usedIds, ...calls.map((c) => c.id)]) ||
          new Set(snapshot.usedIds).size !== snapshot.usedIds.length
        )
          fail('GROUP_REFUSAL_PAIRING');
        const expected = {
          ...prior,
          phase: 'result-consumed',
          cursor: calls.length,
          result: null,
          inFlight: null,
          corrections: 1,
          failureCode: (prior.corrections ?? 0) >= 1 ? 'CORRECTION_LIMIT' : null,
          usedIds: [...prior.usedIds, ...calls.map((c) => c.id)],
          messages: snapshot.messages
        };
        if (canonical(expected) !== canonical(snapshot)) fail('GROUP_REFUSAL_STATE_CHANGED');
        const definition = parsed<Definition>(row.definition, 65536);
        let shared;
        for (let i = 0; i < calls.length; i++) {
          const call = calls[i],
            m = snapshot.messages[prior.messages.length + i],
            r = m?.result!,
            v = r?.validation;
          if (
            m?.role !== 'tool' ||
            m.callId !== call.id ||
            r.callId !== call.id ||
            r.status !== 'rejected' ||
            r.dispatched !== false ||
            r.durationMs !== 0 ||
            v?.schemaVersion !== 'specialist-group-refusal@1' ||
            v.runId !== runId ||
            v.groupHash !== sha(calls) ||
            v.requestHash !== sha(call) ||
            canonical(v.callIds) !== canonical(calls.map((c) => c.id)) ||
            v.repairable !== true ||
            r.error !== v.code ||
            v.code !==
              (call.id === v.ownerCallId
                ? 'SPECIALIST_SINGLE_CALL_REQUIRED'
                : 'GROUP_NOT_DISPATCHED')
          )
            fail('GROUP_REFUSAL_IDENTITY');
          fields(m, ['role', 'callId', 'result']);
          fields(r, ['callId', 'status', 'dispatched', 'error', 'validation', 'durationMs']);
          fields(v, [
            'schemaVersion',
            'runId',
            'ownerBinding',
            'groupHash',
            'callIds',
            'ownerCallId',
            'code',
            'repairable',
            'requestHash'
          ]);
          if (
            calls.filter((c) => c.id === v.ownerCallId).length !== 1 ||
            !definition.bindings.adapters.some((b) => canonical(b) === canonical(v.ownerBinding))
          )
            fail('GROUP_REFUSAL_OWNER_BINDING');
          const identity = canonical({
            ownerBinding: v.ownerBinding,
            ownerCallId: v.ownerCallId
          });
          if (shared && shared !== identity) fail('GROUP_REFUSAL_IDENTITY');
          shared = identity;
        }
      }
      function* askResponseEffects(
        row: RunRow,
        initial: State,
        expected: Checkpoint
      ): Statements<RunRow> {
        const state = originalResponseState(initial, expected, 'proposal-sealed');
        const history = yield* responseHistoryEffects(row, state);
        const previous = history.at(-1);
        if (
          interaction
            ? history.length >=
                (state.definition.config.interaction as { maxQuestions: number }).maxQuestions ||
              (previous && !previous.adoption)
            : previous
        )
          fail('QUESTION_LIMIT');
        const snapshot = state.snapshot,
          proposal = snapshot.proposal;
        if (proposal?.kind !== 'calls' || proposal.calls.length !== 1 || snapshot.cursor !== 0)
          fail('INVALID_ORDINARY_RESPONSE');
        const call = validateResponseCall(proposal.calls[0]);
        if (
          snapshot.usedIds.includes(call.id) ||
          snapshot.toolsDispatched >= state.definition.limits.maxTools
        )
          fail('INVALID_ORDINARY_RESPONSE');
        const root = (yield ['row', 'SELECT * FROM roots WHERE root_id=$1', rootId]) as
          RunRoot | undefined;
        if (!root) fail('CORRUPT_ROOT');
        if (root.tool_used >= root.tool_limit) fail('ROOT_BUDGET_EXHAUSTED');
        const fact = {
          schemaVersion: interaction ? INTERACTION_PROFILE : RESPONSE_PROFILE,
          ...(interaction ? { ordinal: history.length + 1 } : {}),
          runId,
          rootId,
          questionId: 'question-' + randomUUID(),
          call: structuredClone(call),
          questionHash: responseHash(call.arguments.question),
          createdAt: now(),
          deadlineAt: state.definition.deadlineAt,
          receipt: null,
          adoption: null
        };
        snapshot.phase = 'awaiting-response';
        snapshot.usedIds.push(call.id);
        snapshot.toolsDispatched++;
        snapshot.responseQuestion = fact.questionId;
        if (interaction) validateInteractionFacts([...history, fact], { ...state, snapshot });
        else validateResponseFact(fact, { ...state, snapshot });
        yield interaction
          ? [
              'change',
              'INSERT INTO human_interactions(run_id,ordinal,question_id,response_id,fact) VALUES($1,$2,$3,NULL,$4)',
              runId,
              fact.ordinal,
              fact.questionId,
              json(fact)
            ]
          : [
              'change',
              'INSERT INTO ordinary_responses(run_id,question_id,response_id,fact) VALUES($1,$2,NULL,$3)',
              runId,
              fact.questionId,
              json(fact)
            ];
        yield ['change', 'UPDATE roots SET tool_used=tool_used+1 WHERE root_id=$1', rootId];
        yield [
          'change',
          'UPDATE runs SET snapshot=$1 WHERE run_id=$2',
          encodeCheckpoint(snapshot),
          runId
        ];
        return yield* getRunEffects(runId);
      }
      function* adoptResponseEffects(
        row: RunRow,
        initial: State,
        expected: Checkpoint
      ): Statements<RunRow | null> {
        const state = originalResponseState(initial, expected, 'awaiting-response');
        const history = yield* responseHistoryEffects(row, state);
        const fact = history.at(-1);
        if (!fact?.receipt) return null;
        if (fact.adoption) fail('INVALID_ORDINARY_RESPONSE');
        const snapshot = state.snapshot;
        snapshot.phase = 'result-committed';
        snapshot.result = interaction ? interactionResult(fact) : responseResult(fact);
        fact.adoption = {
          adoptedAt: now(),
          checkpointHash: interaction ? interactionAdoptionHash(fact) : adoptionHash(fact)
        };
        if (interaction) validateInteractionFacts(history, { ...state, snapshot });
        else validateResponseFact(fact, { ...state, snapshot });
        yield [
          'change',
          `UPDATE ${responseTable()} SET fact=$1 WHERE run_id=$2 AND question_id=$3`,
          json(fact),
          runId,
          fact.questionId
        ];
        yield [
          'change',
          'UPDATE runs SET snapshot=$1 WHERE run_id=$2',
          encodeCheckpoint(snapshot),
          runId
        ];
        return yield* getRunEffects(runId);
      }
      function* queryProtectedPagesEffects(
        row: RunRow,
        state: Checkpoint,
        callId: string,
        query: string,
        documents: SourceDocument[]
      ): Statements<ReturnType<typeof queryValue>> {
        if (!protectedProfile) fail('DOCUMENT_PROFILE_REQUIRED');
        const call = state.proposal?.calls?.[state.cursor],
          { authority, definition } = yield* protectedScopeEffects(row);
        yield* currentDependenciesEffects(db, row);
        const querySha256 = queryHash(query);
        if (
          !definition.config.allowedTools?.includes('search_pages') ||
          state.phase !== 'tool-dispatched' ||
          call?.name !== 'search_pages' ||
          call.id !== callId ||
          !identifier(callId)
        )
          fail('PROTECTED_QUERY_DISPATCH_REQUIRED');
        fields(call.arguments, ['query'], [], 'INVALID_PROTECTED_QUERY');
        if (call.arguments.query !== query) fail('PROTECTED_QUERY_MISMATCH');
        if (!Array.isArray(documents) || documents.length !== 2)
          fail('INVALID_PROTECTED_QUERY_CORPUS');
        json(documents, 262144);
        const ids = new Set();
        for (const doc of documents) {
          fields(doc, ['id', 'name', 'version', 'pages'], [], 'INVALID_PROTECTED_QUERY_CORPUS');
          const grant = yield* grantFromEffects(db, doc.id);
          if (
            ids.has(doc.id) ||
            doc.name !== grant.manifest.name ||
            doc.version !== grant.manifest.version ||
            !Array.isArray(doc.pages) ||
            doc.pages.length !== grant.manifest.pages.length
          )
            fail('INVALID_PROTECTED_QUERY_CORPUS');
          ids.add(doc.id);
          for (let i = 0; i < doc.pages.length; i++)
            if (
              typeof doc.pages[i] !== 'string' ||
              Buffer.byteLength(doc.pages[i]) > 64000 ||
              digest(doc.pages[i]) !== grant.manifest.pages[i].sha256
            )
              fail('INVALID_PROTECTED_QUERY_CORPUS');
        }
        const old = (yield [
          'row',
          'SELECT * FROM protected_query_facts WHERE run_id=$1 AND call_id=$2',
          runId,
          callId
        ]) as QueryRow | undefined;
        if (old) {
          const fact = yield* queryFactFromEffects(db, old, true);
          if (fact.querySha256 !== querySha256) fail('PROTECTED_QUERY_MISMATCH');
          return queryValue(fact);
        }
        const allowedDocuments = [];
        for (const id of definition.config.allowedDocuments!)
          if ((yield* grantFromEffects(db, id)).status === 'allowed') allowedDocuments.push(id);
        const candidates = allowedDocuments.length
          ? (searchPages as PageSearch)({ query, documents, allowedDocuments, limit: 2 })
          : [];
        const bound = [];
        for (const hit of candidates) {
          const grant = yield* grantFromEffects(db, hit.documentId);
          bound.push({
            documentId: hit.documentId,
            documentVersion: grant.manifest.version,
            documentManifestHash: grant.manifest_hash,
            page: hit.page,
            score: hit.score
          });
        }
        const fact = {
          schemaVersion: 'protected-query-fact@1',
          authorityId: authority.authorityId,
          libraryId: authority.libraryId,
          runId,
          callId,
          querySha256,
          limit: 2,
          candidates: bound
        };
        if (
          (
            (yield [
              'row',
              'SELECT COUNT(*) AS n FROM protected_query_facts WHERE run_id=$1',
              runId
            ]) as { n: number }
          ).n >= definition.limits.maxTools
        )
          fail('PROTECTED_QUERY_LIMIT');
        yield [
          'change',
          'INSERT INTO protected_query_facts VALUES($1,$2,$3)',
          runId,
          callId,
          json(fact, 4096)
        ];
        return queryValue(fact);
      }
      function* registerProtectedOutputEffects(
        row: RunRow,
        state: Checkpoint,
        proof: unknown
      ): Statements<OutputFact['reportReceipt']> {
        if (!protectedProfile) fail('DOCUMENT_PROFILE_REQUIRED');
        const call = state.proposal?.calls?.[state.cursor];
        if (
          state.phase !== 'tool-dispatched' ||
          call?.name !== 'save_report' ||
          typeof call.id !== 'string'
        )
          fail('PROTECTED_OUTPUT_DISPATCH_REQUIRED');
        const output = validateProtectedOutputProof(
          proof,
          yield* outputProtectionEffects(row),
          yield* currentDependenciesEffects(db, row)
        );
        if (output.reportReceipt.operationId !== call.id) fail('PROTECTED_OUTPUT_CALL_MISMATCH');
        const old = yield* registeredOutputEffects(db, row);
        if (old) {
          if (canonical(old) !== canonical(output)) fail('PROTECTED_OUTPUT_CONFLICT');
          return structuredClone(old.reportReceipt);
        }
        yield [
          'change',
          'INSERT INTO protected_outputs(run_id,fact) VALUES($1,$2)',
          runId,
          json(output, PROTECTED_OUTPUT_BYTES)
        ];
        return structuredClone(output.reportReceipt);
      }
      function* bindProtectedSourceEffects(
        row: RunRow,
        source: Source,
        resultRef: string
      ): Statements<Source> {
        const { authority, definition } = yield* protectedScopeEffects(row);
        const grant = yield* grantFromEffects(db, source?.documentId);
        if (!definition.config.allowedDocuments!.includes(grant.document_id))
          fail('PROTECTED_SCOPE_MISMATCH');
        if (grant.status !== 'allowed') fail('DOCUMENT_REVOKED');
        const fact = bindProtectedSource({
          authority,
          manifest: grant.manifest,
          source,
          resultRef
        });
        const old = (yield [
          'row',
          'SELECT fact FROM protected_dependencies WHERE run_id=$1 AND result_ref=$2',
          runId,
          resultRef
        ]) as { run_id: string; result_ref: string; fact: string } | undefined;
        if (old) {
          if (canonical(parsed<Source>(old.fact, 4096)) !== canonical(fact))
            fail('PROTECTED_BINDING_MISMATCH');
          return structuredClone(fact);
        }
        if (
          (
            (yield [
              'row',
              'SELECT COUNT(*) AS n FROM protected_dependencies WHERE run_id=$1',
              runId
            ]) as { n: number }
          ).n >= 4
        )
          fail('PROTECTED_DEPENDENCY_LIMIT');
        yield [
          'change',
          'INSERT INTO protected_dependencies VALUES($1,$2,$3)',
          runId,
          resultRef,
          json(fact, 4096)
        ];
        return structuredClone(fact);
      }
      async function commitPostgresPublication(proposed: Prepared, expectedRevision?: number) {
        initialPublicationAck = undefined;
        let candidate;
        try {
          const committed = await withClaimedPostgresWriter(
            runId,
            owner,
            fence,
            true,
            async (tx: Tx, row) => {
              if (scheduled) await assertScheduledWorkRun(tx, row, scheduleReference);
              const state = await asyncView(tx, row);
              publicationScope(row, state);
              const prepared = validatePublication(proposed);
              if (prepared.content.assessment) verifyReportDeliveryState(state, prepared);
              if (prepared.runId !== row.run_id || prepared.rootId !== row.root_id)
                fail('PUBLICATION_SCOPE_MISMATCH');
              let protectedOutput = null;
              if (protectedProfile) {
                const deps = await runSessionEffectsAsync(tx, currentDependenciesEffects(db, row));
                if (!deps.length) fail('PROTECTED_DEPENDENCY_REQUIRED');
                protectedOutput = await runSessionEffectsAsync(tx, requiredReportEffects(db, row));
              }
              const versions = await publicationFactsAsync(tx, row, state);
              const {
                operations = [],
                receipt,
                idempotent
              } = planPublication(row, prepared, expectedRevision, versions, protectedOutput);
              for (const [sql, args, requireOne] of operations) {
                const changed = (await tx.query(sql, args)).rowCount;
                if (requireOne && changed !== 1) fail('PUBLICATION_IDENTITY_UNAVAILABLE');
              }
              const result = { receipt: structuredClone(receipt), idempotent };
              if (expectedRevision === undefined)
                candidate = publicationWitness(row, proposed, result, () => state, true);
              return result;
            }
          );
          if (candidate) initialPublicationAck = candidate;
          return committed;
        } catch (error) {
          // A statement error before the full write plan leaves no
          // witness. Never retry; only an exact committed row can
          // recover an unknown COMMIT.
          if ((error as { code?: string } | null)?.code === 'POSTGRES_ACK_UNKNOWN' && candidate)
            initialPublicationAck = candidate;
          throw error;
        }
      }
      return Object.freeze({
        dispatchKnowledgeQuery: (callId: string, stage: string) =>
          knowledgeQueries.dispatch({ runId, owner, fence }, callId, stage),
        completeKnowledgeQuery: (callId: string, encoded: unknown) =>
          knowledgeQueries.complete({ runId, owner, fence }, callId, encoded),
        queryProtectedPages(callId: string, query: string, documents: SourceDocument[]) {
          if (!protectedProfile) fail('DOCUMENT_PROFILE_REQUIRED');
          return transaction(() => {
            const row = writer(runId, owner, fence);
            return runSessionEffectsSync(
              db,
              queryProtectedPagesEffects(row, view(row).snapshot, callId, query, documents)
            );
          });
        },
        registerProtectedOutput(proof: unknown) {
          if (!protectedProfile) fail('DOCUMENT_PROFILE_REQUIRED');
          return transaction(() => {
            const row = writer(runId, owner, fence);
            return runSessionEffectsSync(
              db,
              registerProtectedOutputEffects(row, view(row).snapshot, proof)
            );
          });
        },
        runId,
        rootId,
        owner,
        fence,
        get leaseUntil() {
          // SQLite exposes this legacy convenience getter. PostgreSQL leases
          // are authoritative only in a freshly awaited fenced read.
          return postgres ? undefined : store.inspect(runId).leaseUntil;
        },
        read() {
          return transaction(() => {
            writer(runId, owner, fence, false);
            return view(getRun(runId));
          });
        },
        renew() {
          return transaction(() => {
            writer(runId, owner, fence, false);
            const until = now() + leaseMs;
            db.change('UPDATE runs SET lease_until=$1 WHERE run_id=$2', until, runId);
            return until;
          });
        },
        rejectProposalGroup(snapshot: Checkpoint) {
          const encoded = encodeCheckpoint(snapshot);
          return transaction(() => {
            const row = writer(runId, owner, fence);
            validateProposalGroupRejection(row, snapshot);
            db.change('UPDATE runs SET snapshot=$1 WHERE run_id=$2', encoded, runId);
            return view(getRun(runId));
          });
        },
        ...(postgres !== undefined && !readOnly
          ? {
              ...(protectedProfile
                ? {
                    queryProtectedPagesAsync(
                      callId: string,
                      query: string,
                      documents: SourceDocument[]
                    ) {
                      return withClaimedPostgresWriter(
                        runId,
                        owner,
                        fence,
                        true,
                        async (tx: Tx, row) =>
                          runSessionEffectsAsync(
                            tx,
                            queryProtectedPagesEffects(
                              row,
                              (await asyncView(tx, row)).snapshot,
                              callId,
                              query,
                              documents
                            )
                          )
                      );
                    },
                    registerProtectedOutputAsync(proof: unknown) {
                      return withClaimedPostgresWriter(
                        runId,
                        owner,
                        fence,
                        true,
                        async (tx: Tx, row) =>
                          runSessionEffectsAsync(
                            tx,
                            registerProtectedOutputEffects(
                              row,
                              (await asyncView(tx, row)).snapshot,
                              proof
                            )
                          )
                      );
                    },
                    bindProtectedSourceAsync(source: Source, resultRef: string) {
                      return withClaimedPostgresWriter(
                        runId,
                        owner,
                        fence,
                        true,
                        async (tx: Tx, row) =>
                          runSessionEffectsAsync(
                            tx,
                            bindProtectedSourceEffects(row, source, resultRef)
                          )
                      );
                    },
                    async reserveAsync(kind: BudgetKind, snapshot: Checkpoint | undefined) {
                      if (!['model', 'tool'].includes(kind)) fail('INVALID_BUDGET_KIND');
                      const encoded =
                        snapshot === undefined ? undefined : encodeCheckpoint(snapshot);
                      return withClaimedPostgresWriter(
                        runId,
                        owner,
                        fence,
                        true,
                        async (tx: Tx, row, root) => {
                          await runSessionEffectsAsync(
                            tx,
                            assertProtectedReservationEffects(row, kind, snapshot)
                          );
                          requireReservationBudget(root, kind, snapshot, () =>
                            parsed<Definition>(row.definition, 65536)
                          );
                          await tx.query(
                            `UPDATE roots SET ${kind}_used=${kind}_used+1 WHERE root_id=$1`,
                            [rootId]
                          );
                          const saved =
                            encoded === undefined
                              ? row
                              : (
                                  await tx.query(
                                    'UPDATE runs SET snapshot=$1 WHERE run_id=$2 RETURNING *',
                                    [encoded, runId]
                                  )
                                ).rows[0];
                          return asyncView(tx, saved);
                        }
                      );
                    }
                  }
                : {}),
              // The native writer checks the owner, fence, lease and deadline
              // in the same transaction as its write.
              ...(!scheduled && !protectedProfile && !dynamicKnowledge
                ? {
                    async dispatchUnmeteredToolAsync(snapshot: Checkpoint) {
                      const encoded = encodeCheckpoint(snapshot);
                      return withClaimedPostgresWriter(
                        runId,
                        owner,
                        fence,
                        true,
                        async (tx: Tx, row) => {
                          requireUnmeteredDispatch(row, await asyncView(tx, row), snapshot);
                          const [saved] = (
                            await tx.query(
                              'UPDATE runs SET snapshot=$1 WHERE run_id=$2 RETURNING *',
                              [encoded, runId]
                            )
                          ).rows;
                          return asyncView(tx, saved);
                        }
                      );
                    }
                  }
                : {}),
              ...((!scheduled || scheduleReference) && !protectedProfile
                ? {
                    async reserveAsync(kind: BudgetKind, snapshot: Checkpoint | undefined) {
                      if (!['model', 'tool'].includes(kind)) fail('INVALID_BUDGET_KIND');
                      const encoded =
                        snapshot === undefined ? undefined : encodeCheckpoint(snapshot);
                      return await withClaimedPostgresWriter(
                        runId,
                        owner,
                        fence,
                        true,
                        async (tx: Tx, row, root) => {
                          requireReservationBudget(root, kind, snapshot, () =>
                            parsed<Definition>(row.definition, 65536)
                          );
                          await tx.query(
                            `UPDATE roots SET ${kind}_used=${kind}_used+1 WHERE root_id=$1`,
                            [rootId]
                          );
                          if (encoded !== undefined) {
                            [row] = (
                              await tx.query(
                                'UPDATE runs SET snapshot=$1 WHERE run_id=$2 RETURNING *',
                                [encoded, runId]
                              )
                            ).rows;
                          }
                          if (dynamicKnowledge && kind === 'tool') {
                            const saved = parsed<Checkpoint>(row.snapshot, MAX_CHECKPOINT_JSON),
                              call = saved.proposal?.calls?.[saved.cursor];
                            if (
                              saved.phase === 'tool-dispatched' &&
                              call?.name === 'knowledge_query'
                            )
                              await runSessionEffectsAsync(
                                tx,
                                reserveKnowledgeQueryEffects(db, row, call) as Statements<unknown>
                              );
                          }
                          return await asyncView(tx, row);
                        }
                      );
                    }
                  }
                : {}),
              ...(ordinary
                ? {
                    askResponseAsync(expected: Checkpoint) {
                      return withClaimedPostgresWriter(
                        runId,
                        owner,
                        fence,
                        true,
                        async (tx: Tx, row) => {
                          const state = await asyncView(tx, row);
                          const saved = await runSessionEffectsAsync(
                            tx,
                            askResponseEffects(row, state, expected)
                          );
                          return asyncView(tx, saved);
                        }
                      );
                    },
                    adoptResponseAsync(expected: Checkpoint) {
                      return withClaimedPostgresWriter(
                        runId,
                        owner,
                        fence,
                        true,
                        async (tx: Tx, row) => {
                          const state = await asyncView(tx, row);
                          const saved = await runSessionEffectsAsync(
                            tx,
                            adoptResponseEffects(row, state, expected)
                          );
                          return saved ? asyncView(tx, saved) : null;
                        }
                      );
                    }
                  }
                : {}),
              rejectProposalGroupAsync(snapshot: Checkpoint) {
                const encoded = encodeCheckpoint(snapshot);
                return withClaimedPostgresWriter(runId, owner, fence, true, async (tx: Tx, row) => {
                  validateProposalGroupRejection(row, snapshot);
                  const [saved] = (
                    await tx.query('UPDATE runs SET snapshot=$1 WHERE run_id=$2 RETURNING *', [
                      encoded,
                      runId
                    ])
                  ).rows;
                  return asyncView(tx, saved);
                });
              },
              async readAsync() {
                return await withClaimedPostgresWriter(runId, owner, fence, false, asyncView);
              },
              async renewAsync() {
                return await withClaimedPostgresWriter(
                  runId,
                  owner,
                  fence,
                  false,
                  async (tx: Tx) => {
                    const until = now() + leaseMs;
                    await tx.query('UPDATE runs SET lease_until=$1 WHERE run_id=$2', [
                      until,
                      runId
                    ]);
                    return until;
                  }
                );
              },
              async releaseAsync() {
                return await withExistingPostgresRun(runId, async (tx: Tx, row) => {
                  if (row.owner === null && row.fence === fence) return false;
                  const root = (
                    await tx.query('SELECT * FROM roots WHERE root_id=$1', [row.root_id])
                  ).rows[0];
                  checkWriter(row, root, owner, fence, false);
                  await tx.query('UPDATE runs SET owner=NULL,lease_until=0 WHERE run_id=$1', [
                    runId
                  ]);
                  return true;
                });
              },
              async finishAsync(snapshot: Checkpoint) {
                const encoded = encodeCheckpoint(snapshot, true);
                return await withClaimedPostgresWriter(
                  runId,
                  owner,
                  fence,
                  false,
                  async (tx: Tx, row) => {
                    if (
                      row.parent_run_id === null &&
                      snapshot.status === 'completed' &&
                      (
                        await tx.query(
                          "SELECT 1 FROM runs WHERE root_id=$1 AND run_id<>$2 AND status='active'",
                          [rootId, runId]
                        )
                      ).rows.length
                    )
                      fail('ACTIVE_CHILD');
                    const [finished] = (
                      await tx.query(
                        'UPDATE runs SET snapshot=$1,status=$2,owner=NULL,lease_until=0 WHERE run_id=$3 RETURNING *',
                        [encoded, snapshot.status, runId]
                      )
                    ).rows;
                    if (row.parent_run_id === null)
                      await tx.query('UPDATE roots SET status=$1 WHERE root_id=$2', [
                        snapshot.status,
                        rootId
                      ]);
                    return await asyncView(tx, finished);
                  }
                );
              },
              async checkpointAsync(snapshot: Checkpoint) {
                const encoded = encodeCheckpoint(snapshot);
                return await withClaimedPostgresWriter(
                  runId,
                  owner,
                  fence,
                  true,
                  async (tx: Tx, row) => {
                    const prior = parsed<Checkpoint>(row.snapshot, MAX_CHECKPOINT_JSON);
                    const needsBasis = Boolean(
                      snapshot.result?.deliveryAssessment ||
                      (prior.result?.deliveryAssessment && snapshot.phase === 'result-consumed')
                    );
                    const basis = needsBasis ? await asyncView(tx, row) : undefined;
                    validateCheckpointTransition(row, snapshot, () => {
                      if (!basis) fail('REPORT_DELIVERY_TRANSITION');
                      return basis;
                    });
                    await tx.query('UPDATE runs SET snapshot=$1 WHERE run_id=$2', [encoded, runId]);
                    return await asyncView(
                      tx,
                      (await tx.query('SELECT * FROM runs WHERE run_id=$1', [runId])).rows[0]
                    );
                  }
                );
              }
            }
          : {}),
        checkpoint(snapshot: Checkpoint) {
          const encoded = encodeCheckpoint(snapshot);
          return transaction(() => {
            const row = writer(runId, owner, fence);
            validateCheckpointTransition(row, snapshot, () => view(row));
            db.change('UPDATE runs SET snapshot=$1 WHERE run_id=$2', encoded, runId);
            return view(getRun(runId));
          });
        },
        askResponse(expected: Checkpoint) {
          return transaction(() => {
            if (!ordinary) fail('ORDINARY_PROFILE_REQUIRED');
            const row = writer(runId, owner, fence);
            const saved = runSessionEffectsSync(db, askResponseEffects(row, view(row), expected));
            return view(saved);
          });
        },
        adoptResponse(expected: Checkpoint) {
          return transaction(() => {
            const row = writer(runId, owner, fence);
            const saved = runSessionEffectsSync(db, adoptResponseEffects(row, view(row), expected));
            return saved ? view(saved) : null;
          });
        },
        bindProtectedSource(source: Source, resultRef: string) {
          return transaction(() => {
            const row = writer(runId, owner, fence);
            return runSessionEffectsSync(db, bindProtectedSourceEffects(row, source, resultRef));
          });
        },
        reserve,
        dispatchUnmeteredTool(snapshot: Checkpoint) {
          const encoded = encodeCheckpoint(snapshot);
          return transaction(() => {
            const row = writer(runId, owner, fence),
              { definition, snapshot: prior } = view(row);
            requireUnmeteredDispatch(row, { definition, snapshot: prior }, snapshot);
            db.change('UPDATE runs SET snapshot=$1 WHERE run_id=$2', encoded, runId);
            return view(getRun(runId));
          });
        },
        publish(prepared: Prepared) {
          initialPublicationAck = undefined;
          let candidate;
          const committed = transaction(() => {
            const row = writer(runId, owner, fence);
            const result = commitPublication(row, prepared);
            candidate = publicationWitness(row, prepared, result, () => view(row));
            return result;
          });
          if (candidate) initialPublicationAck = candidate;
          return committed;
        },
        confirmInitialPublication(prepared: Prepared) {
          const witness = initialPublicationAck;
          if (!witness || canonical(validatePublication(prepared)) !== witness.prepared)
            return null;
          return transaction(() => {
            const row = writer(runId, owner, fence);
            if (row.snapshot !== witness.snapshot || row.definition !== witness.definition)
              return null;
            return confirmPublicationWitness(witness, prepared, publicationFacts(row));
          });
        },
        ...(postgres !== undefined && (!scheduled || scheduleReference)
          ? {
              async publishAsync(proposed: Prepared) {
                return commitPostgresPublication(proposed);
              },
              async replacePublicationAsync(proposed: Prepared, expectedRevision: number) {
                if (
                  !Number.isSafeInteger(expectedRevision) ||
                  expectedRevision < 1 ||
                  expectedRevision > 3
                )
                  fail('INVALID_PUBLICATION_REVISION');
                return commitPostgresPublication(proposed, expectedRevision);
              },
              async confirmInitialPublicationAsync(prepared: Prepared) {
                const witness = initialPublicationAck;
                if (!witness || canonical(validatePublication(prepared)) !== witness.prepared)
                  return null;
                return await withExistingPostgresRun(
                  runId,
                  async (tx: Tx, row) => {
                    const [root] = (
                      await tx.query('SELECT * FROM roots WHERE root_id=$1', [row.root_id])
                    ).rows;
                    checkWriter(row, root, owner, fence);
                    if (row.snapshot !== witness.snapshot || row.definition !== witness.definition)
                      return null;
                    const state = await asyncView(tx, row);
                    return confirmPublicationWitness(
                      witness,
                      prepared,
                      await publicationFactsAsync(tx, row, state)
                    );
                  },
                  true
                );
              }
            }
          : {}),
        replacePublication(prepared: Prepared, expectedRevision: number) {
          if (expectedRevision === undefined) fail('INVALID_PUBLICATION_REVISION');
          return transaction(() =>
            commitPublication(writer(runId, owner, fence), prepared, expectedRevision)
          );
        },
        finish(snapshot: Checkpoint) {
          const encoded = encodeCheckpoint(snapshot, true);
          return transaction(() => {
            const row = writer(runId, owner, fence, false);
            if (
              row.parent_run_id === null &&
              snapshot.status === 'completed' &&
              db.row(
                "SELECT 1 FROM runs WHERE root_id=$1 AND run_id<>$2 AND status='active'",
                rootId,
                runId
              )
            )
              fail('ACTIVE_CHILD');
            db.change(
              'UPDATE runs SET snapshot=$1,status=$2,owner=NULL,lease_until=0 WHERE run_id=$3',
              encoded,
              snapshot.status,
              runId
            );
            if (row.parent_run_id === null)
              db.change('UPDATE roots SET status=$1 WHERE root_id=$2', snapshot.status, rootId);
            return view(getRun(runId));
          });
        },
        confirmTerminalFinish(expected: Checkpoint) {
          if (!terminalFinishCandidate(expected)) return null;
          return transaction(() => {
            const row = getRun(runId),
              state = view(row);
            if (!matchesTerminalFinish(row, state, expected)) return null;
            return terminalFinishProof(publicationFacts(row).at(-1), expected);
          });
        },
        ...(postgres !== undefined
          ? {
              async confirmTerminalFinishAsync(expected: Checkpoint) {
                if (!terminalFinishCandidate(expected)) return null;
                // This is a fresh, read-only snapshot after the old transaction
                // has closed. Do not acquire the writer lock or replay a finish.
                return await withExistingPostgresRun(
                  runId,
                  async (tx: Tx, row) => {
                    const state = await asyncView(tx, row);
                    if (!matchesTerminalFinish(row, state, expected)) return null;
                    const saved = (await publicationFactsAsync(tx, row, state)).at(-1);
                    return terminalFinishProof(saved, expected);
                  },
                  true
                );
              }
            }
          : {}),
        release() {
          return transaction(() => {
            const row = getRun(runId);
            if (row.owner === null && row.fence === fence) return false;
            writer(runId, owner, fence, false);
            db.change('UPDATE runs SET owner=NULL,lease_until=0 WHERE run_id=$1', runId);
            return true;
          });
        },
        rootBudget: Object.freeze({
          rootId,
          claim: (kind: BudgetKind) => {
            reserve(kind);
          },
          snapshot: () => store.inspect(runId).rootUsage
        })
      });
    }
  };
  if (readOnly)
    return bindPostgresSession(
      Object.freeze({
        directory,
        schemaVersion: scheduled
          ? 5
          : protectedProfile
            ? 4
            : interaction
              ? 6
              : ordinary
                ? 3
                : dynamicKnowledge
                  ? 7
                  : 2,
        readOnly: true,
        researchDeliveryParts: store.researchDeliveryParts,
        ...(store.readResearchDeliveryContextAsync
          ? { readResearchDeliveryContextAsync: store.readResearchDeliveryContextAsync }
          : {}),
        knowledgeQueryEffect: store.knowledgeQueryEffect,
        knowledgeQueryBudget: store.knowledgeQueryBudget,
        ...(store.knowledgeQueryEffectAsync
          ? {
              inspectKnowledgeQueriesAsync: store.inspectKnowledgeQueriesAsync,
              knowledgeQueryEffectAsync: store.knowledgeQueryEffectAsync
            }
          : {}),
        childOperation: store.childOperation,
        ...(store.childOperationAsync
          ? {
              childOperationAsync: store.childOperationAsync,
              listChildrenAsync: store.listChildrenAsync,
              readChildParentContextAsync: store.readChildParentContextAsync
            }
          : {}),
        controlFact: store.controlFact,
        ...(store.controlFactAsync ? { controlFactAsync: store.controlFactAsync } : {}),
        publication: store.publication,
        publicationRevisions: store.publicationRevisions,
        publicationEvent: store.publicationEvent,
        confirmPublication: store.confirmPublication,
        ...(store.confirmPublicationAsync ? { confirmPublicationAsync } : {}),
        ...(postgres
          ? {
              publicationRevisionsAsync: store.publicationRevisionsAsync,
              publicationAsync: store.publicationAsync,
              publicationEventAsync: store.publicationEventAsync
            }
          : {}),
        inspect: store.inspect,
        ...(postgres
          ? {
              inspectAsync: store.inspectAsync,
              inspectAdmissionPairAsync: store.inspectAdmissionPairAsync
            }
          : {}),
        findChild: store.findChild,
        listChildren: store.listChildren,
        ...(ordinary
          ? {
              response: store.response,
              responseStatus: store.responseStatus,
              responseHistory: store.responseHistory,
              ...(store.responseHistoryAsync
                ? { responseHistoryAsync: store.responseHistoryAsync }
                : {})
            }
          : {}),
        ...(scheduled
          ? {
              inspectSchedule: store.inspectSchedule,
              publication: store.publication,
              publicationRevisions: store.publicationRevisions,
              publicationEvent: store.publicationEvent
            }
          : {}),
        ...(protectedProfile
          ? {
              ...protectedAsyncReads,
              verifyProtectedQueryResult: store.verifyProtectedQueryResult,
              protectedOutput: store.protectedOutput,
              consumeProtectedSource: store.consumeProtectedSource,
              protectedDependencies: store.protectedDependencies,
              readProtectedOutput: store.readProtectedOutput,
              listProtectedOutputs: store.listProtectedOutputs
            }
          : {}),
        close: store.close
      }),
      postgres
    );
  if (postgres !== undefined)
    dispatchOwners.set(store, (admission, runId, op) => {
      if (closed || readOnly) fail('ADMISSION_SESSION_AUTHORITY_REQUIRED');
      return withPostgresDispatchProof(
        postgres,
        admission,
        async (tx: Tx, tables: readonly string[]) => {
          const owners = (await tx.query('SELECT kind, profile_version FROM owner_bindings')).rows;
          if (
            owners.length !== 1 ||
            owners[0].kind !== 'session' ||
            owners[0].profile_version !== db.profileVersion
          )
            fail('POSTGRES_PROFILE_MISMATCH');
          const [row] = (await tx.query('SELECT * FROM runs WHERE run_id=$1', [runId])).rows;
          if (!row) fail('UNKNOWN_RUN');
          return { state: await asyncView(tx, row), tables };
        },
        (tx: Tx, { state, tables }: { state: State; tables: readonly string[] }) =>
          op(tx, state, tables)
      );
    });
  const activeChildrenSql =
    "SELECT 1 FROM runs WHERE root_id=$1 AND run_id<>$2 AND (status='active' OR owner IS NOT NULL OR lease_until<>0)";
  const unsettledRootSql =
    "SELECT 1 FROM runs WHERE root_id=$1 AND (status='active' OR owner IS NOT NULL OR lease_until<>0)";
  function checkActiveAdmissionProof(
    ticket: Ticket,
    current: State,
    expired: boolean,
    hasUnsettledChildren: boolean
  ) {
    if (
      ticket.runId !== ticket.rootId ||
      current.parentRunId !== null ||
      current.snapshot.purpose !== undefined
    )
      fail('ADMISSION_RELEASE_SCOPE_UNSUPPORTED');
    if (
      current.rootId !== ticket.rootId ||
      current.status !== 'active' ||
      current.rootStatus !== 'active' ||
      current.snapshot.phase !== 'model-reserved' ||
      current.owner !== ticket.owner ||
      current.fence !== ticket.fence ||
      (expired ? current.leaseUntil > now() : current.leaseUntil <= now())
    )
      fail('ADMISSION_ACTIVE_OWNER_MISMATCH');
    if (hasUnsettledChildren) fail('ADMISSION_ACTIVE_CHILD_BLOCKED');
    const input = current.snapshot.working;
    if (
      current.snapshot.gatewayOutcome !== 'unknown' ||
      current.snapshot.rounds !== ticket.round ||
      current.rootUsage.model !== ticket.modelOrdinal ||
      input?.hash !== ticket.inputHash ||
      !Array.isArray(input.messages) ||
      digest(JSON.stringify(input.messages)) !== ticket.inputHash
    )
      fail('ADMISSION_TERMINAL_RESERVATION_MISMATCH');
  }
  function checkTerminalAdmissionProof(
    ticket: Ticket,
    current: State,
    root: State,
    hasUnsettledChildren: boolean
  ) {
    if (
      ticket.runId !== ticket.rootId ||
      current.parentRunId !== null ||
      current.snapshot.purpose !== undefined
    )
      fail('ADMISSION_RELEASE_SCOPE_UNSUPPORTED');
    if (
      current.rootId !== ticket.rootId ||
      root.parentRunId !== null ||
      current.status === 'active' ||
      current.rootStatus === 'active' ||
      root.status === 'active' ||
      current.snapshot.phase !== 'terminal' ||
      current.owner !== null ||
      current.leaseUntil !== 0 ||
      current.fence !== ticket.fence
    )
      fail('ADMISSION_RUN_NOT_TERMINAL');
    if (hasUnsettledChildren) fail('ADMISSION_RUN_NOT_TERMINAL');
    const input =
      current.snapshot.purpose === 'compaction'
        ? current.snapshot.summaryRequest
        : current.snapshot.working;
    if (
      current.snapshot.gatewayOutcome !== 'unknown' ||
      current.snapshot.rounds !== ticket.round ||
      current.rootUsage.model !== ticket.modelOrdinal ||
      input?.hash !== ticket.inputHash ||
      !Array.isArray(input.messages) ||
      digest(JSON.stringify(input.messages)) !== ticket.inputHash
    )
      fail('ADMISSION_TERMINAL_RESERVATION_MISMATCH');
    return Object.freeze({
      runId: current.runId,
      rootId: current.rootId,
      fence: current.fence,
      modelOrdinal: current.rootUsage.model,
      snapshotSha256: digest(canonical(current.snapshot)),
      status: current.status,
      rootStatus: current.rootStatus,
      leaseUntil: 0,
      gatewayOutcome: 'unknown'
    });
  }
  if (postgres === undefined) {
    activeAdmissionOwners.set(store, (ticket, persistStop, expired = false) =>
      transaction(() => {
        const current = view(getRun(ticket.runId));
        checkActiveAdmissionProof(
          ticket,
          current,
          expired,
          Boolean(db.row(activeChildrenSql, ticket.rootId, ticket.runId))
        );
        // SQLite only. PostgreSQL uses the single paired transaction below.
        const event = persistStop();
        cancelRoot(ticket.rootId);
        return event;
      })
    );
    terminalAdmissionOwners.set(store, (ticket, operation) =>
      transaction(() => {
        const current = view(getRun(ticket.runId)),
          root = view(getRun(ticket.rootId));
        return operation(
          checkTerminalAdmissionProof(
            ticket,
            current,
            root,
            Boolean(db.row(unsettledRootSql, ticket.rootId))
          )
        );
      })
    );
  } else
    postgresAdmissionOwners.set(store, (admission, ticket, mode, operation) => {
      if (closed || readOnly) fail('ADMISSION_SESSION_AUTHORITY_REQUIRED');
      return withPostgresDispatchProof(
        postgres,
        admission,
        async (tx: Tx, tables: readonly string[]) => {
          const owners = (await tx.query('SELECT kind, profile_version FROM owner_bindings')).rows;
          if (
            owners.length !== 1 ||
            owners[0].kind !== 'session' ||
            owners[0].profile_version !== db.profileVersion
          )
            fail('POSTGRES_PROFILE_MISMATCH');
          const row = await runSessionEffectsAsync(tx, getRunEffects(ticket.runId));
          const current = await asyncView(tx, row);
          if (mode === 'expired' || mode === 'active') {
            const children = (await tx.query(activeChildrenSql, [ticket.rootId, ticket.runId]))
              .rows;
            checkActiveAdmissionProof(ticket, current, mode === 'expired', children.length > 0);
            // Session and Admission commit together after the ticket read/stop
            // check. A failed write rolls back the cancellation as well.
            await runSessionEffectsAsync(
              tx,
              cancelSessionRootEffects(ticket.rootId, cancelledCheckpointBytes)
            );
            return { proof: null, tables };
          }
          const root =
            ticket.rootId === ticket.runId
              ? current
              : await asyncView(tx, await runSessionEffectsAsync(tx, getRunEffects(ticket.rootId)));
          const unsettled = (await tx.query(unsettledRootSql, [ticket.rootId])).rows;
          return {
            proof: checkTerminalAdmissionProof(ticket, current, root, unsettled.length > 0),
            tables
          };
        },
        (tx: Tx, { proof, tables }: { proof: TerminalProof | null; tables: readonly string[] }) =>
          operation(tx, proof, tables)
      );
    });
  return bindPostgresSession(Object.freeze(store), postgres);
}

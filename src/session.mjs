import { runSessionEffectsAsync, runSessionEffectsSync } from './session-row-effects.mjs';
import {
  preparePostgresOwner,
  withExistingPostgresSession,
  withPostgresDispatchProof,
  withPostgresDispatchSessionTurn
} from './postgres/async-transaction.mts';
import {
  RESEARCH_DELIVERY_SCHEMA,
  hasResearchDelivery,
  hasResearchDeliveryTable,
  readResearchDeliveryParts,
  readResearchDeliveryPartsEffects,
  appendResearchDeliveryPart,
  appendResearchDeliveryPartEffects,
  validateResearchDeliveryDatabaseEffects
} from './research-delivery-parts.mjs';
import {
  RESEARCH_CONTROL,
  DAILY_BRIEF_BUDGET,
  INPUT_CHART_PROMPT_REVISION
} from './runtime/product-contract.mts';
import { isResearchToolMenu } from './research-tool-menu.mjs';
import { createRequire } from 'node:module';
import { isReasoningEffort } from './gateway.mjs';
import { validResearchProfile } from './research-intent.mjs';
import {
  initializeKnowledgeQueryEffects,
  knowledgeQuerySchemas,
  hasKnowledgeQueryTables,
  validateKnowledgeQueryConfig,
  validateKnowledgeQueryDatabaseEffects,
  createSessionKnowledgeQueries,
  readKnowledgeQueryReceiptEffects,
  readKnowledgeQueryBudgetEffects,
  reserveKnowledgeQueryEffects,
  dispatchKnowledgeQueryEffects,
  completeKnowledgeQueryEffects
} from './knowledge-query-session.mjs';
import { verifyReportDeliveryState, publicReportAssessment } from './report-assessment.mjs';
import {
  INTERACTION_PROFILE,
  validateInteractionDefinition,
  validateInteractionFacts,
  interactionResult,
  interactionAdoptionHash
} from './human-interaction.mjs';
import { validateControlObservations, ORIGINAL_READ_CORRECTION } from './run-control.mjs';
import {
  SCHEDULE_PROFILE,
  prepareSchedule,
  hasScheduleComposition,
  validateScheduleReference,
  scheduleCanonical
} from './schedule.mjs';
import { searchPages } from './retrieval.mjs';
import { validateProtectedHostSnapshot, validateProtectedCsvResult } from './tools.mjs';
import {
  validateProtectedOutputFact,
  validateProtectedOutputProof,
  validateProtectedSourcePayload,
  PROTECTED_OUTPUT_BYTES
} from './artifacts.mjs';
import {
  DOCUMENT_REVOCATION_PROFILE,
  validateDocumentManifest,
  documentManifestHash,
  bindProtectedSource,
  validateProtectedSourceBinding
} from './source.mjs';
import { validateRuntimeCheckpoint } from './runtime.mjs';
import {
  createCancelledCheckpointEncoder,
  validateSessionCheckpoint
} from './session/checkpoint-profile.mts';
import {
  RESPONSE_PROFILE,
  hasOwnerClarification,
  hasResponseComposition,
  hasResponseSemantics,
  validateResponseProfile,
  validateResponseFact,
  validateResponseCall,
  responseCanonical,
  responseHash,
  responseText,
  responseId,
  responseResult,
  adoptionHash
} from './human-response.mjs';
import { validateTaskTime } from './temporal.mjs';
import { DatabaseSync } from 'node:sqlite';
import { localRows } from './local-runtime-rows.mjs';
import { bindPostgresSession } from './postgres/owner-binding.mts';
import { lstatSync, realpathSync, openSync, closeSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import {
  PUBLICATION_BINDING,
  PUBLICATION_TEXT_MAX_BYTES,
  validatePublication,
  validatePublicationReceipt,
  committedPublicationEvent
} from './publication.mjs';
import { ensureSafeDirectory } from './storage-files.mjs';
import { prepareSessionRecovery } from './session-recovery.mjs';
import { resolveStorageDirectory } from './storage-path.mts';
import {
  cancelSessionRootEffects,
  cancelSessionRootSync,
  cancelSessionRunAsync,
  cancelSessionRunSync
} from './session-cancellation.mjs';
import { readSessionRowViewAsync, readSessionRowViewSync } from './session-row-view.mjs';
import {
  DOCUMENT_AUTHORITY_ROWS_SQL,
  validateDocumentAuthorityRows,
  validateProtectedSessionScope,
  protectedSessionArtifactScope,
  validateProtectedSessionView,
  readProtectedSessionViewAsync
} from './session-protected-view.mjs';
import {
  RESPONSE_ROW_SQL,
  INTERACTION_ROWS_SQL,
  validateStoredResponse,
  validateStoredInteractions,
  readSessionResponseAsync
} from './session-response-rows.mjs';

// Only an original writable Session instance can hold the terminal proof lock.
const terminalAdmissionOwners = new WeakMap(),
  activeAdmissionOwners = new WeakMap(),
  dispatchOwners = new WeakMap(),
  postgresAdmissionOwners = new WeakMap();
export function withAdmissionDispatchOwner(session, admission, runId, operation) {
  const check = dispatchOwners.get(session);
  if (!check || typeof operation !== 'function') fail('ADMISSION_SESSION_AUTHORITY_REQUIRED');
  return check(admission, runId, operation);
}
export function withPostgresAdmissionSettlementOwner(session, admission, ticket, mode, operation) {
  const check = postgresAdmissionOwners.get(session);
  if (
    !check ||
    typeof operation !== 'function' ||
    !['terminal', 'expired', 'active'].includes(mode)
  )
    fail('ADMISSION_SESSION_AUTHORITY_REQUIRED');
  return check(admission, ticket, mode, operation);
}
export function withTerminalAdmissionOwner(session, ticket, operation) {
  const check = terminalAdmissionOwners.get(session);
  if (!check || typeof operation !== 'function')
    throw Object.assign(new Error('ADMISSION_SESSION_AUTHORITY_REQUIRED'), {
      code: 'ADMISSION_SESSION_AUTHORITY_REQUIRED'
    });
  return check(ticket, operation);
}

export function revokeActiveAdmissionOwner(session, ticket, persistStop) {
  const revoke = activeAdmissionOwners.get(session);
  if (!revoke || typeof persistStop !== 'function')
    throw Object.assign(new Error('ADMISSION_SESSION_AUTHORITY_REQUIRED'), {
      code: 'ADMISSION_SESSION_AUTHORITY_REQUIRED'
    });
  return revoke(ticket, persistStop);
}

export function fenceExpiredAdmissionOwner(session, ticket, persistStop) {
  const revoke = activeAdmissionOwners.get(session);
  if (!revoke || typeof persistStop !== 'function')
    throw Object.assign(new Error('ADMISSION_SESSION_AUTHORITY_REQUIRED'), {
      code: 'ADMISSION_SESSION_AUTHORITY_REQUIRED'
    });
  return revoke(ticket, persistStop, true);
}

const APP_ID = 0x4f455446;
const SCHEMA_VERSION = 2;
const MAX_JSON = 3 * 1048576;
// Checkpoints may repeat report, proposal, answer and outcome bodies.
const MAX_CHECKPOINT_JSON = 12 * 1048576;
const MAX_PUBLICATION_JSON = 6 * PUBLICATION_TEXT_MAX_BYTES + 393216;
const fail = (code) => {
  throw Object.assign(new Error(code), { code });
};
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const identifier = (value) =>
  typeof value === 'string' &&
  /^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,199}$/.test(value) &&
  !value.includes('://');
const digest = (value) => createHash('sha256').update(value).digest('hex');
const hash = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const canonical = (value) =>
  JSON.stringify(value, function (key, item) {
    return object(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((name) => [name, item[name]])
        )
      : item;
  });
// This synchronous ledger validator runs for both products. Load the accounting
// table only for a persisted metered research contract, never for generic CLI work.
const requirePolicy = createRequire(import.meta.url);

function fields(value, required, optional = [], code = 'INVALID_DEFINITION') {
  if (
    !object(value) ||
    required.some((key) => !Object.hasOwn(value, key)) ||
    Object.keys(value).some((key) => !required.includes(key) && !optional.includes(key))
  )
    fail(code);
}
function json(value, maximum = MAX_JSON) {
  let nodes = 0;
  function check(item, depth) {
    if (++nodes > 100000 || depth > 64) fail('JSON_BOUND');
    if (item === null || typeof item === 'boolean') return;
    if (typeof item === 'string') {
      if (Buffer.byteLength(item) > maximum) fail('JSON_BOUND');
      return;
    }
    if (typeof item === 'number') {
      if (!Number.isFinite(item)) fail('INVALID_JSON');
      return;
    }
    if (!object(item) && !Array.isArray(item)) fail('INVALID_JSON');
    if (
      Object.getPrototypeOf(item) !== Object.prototype &&
      Object.getPrototypeOf(item) !== Array.prototype &&
      Object.getPrototypeOf(item) !== null
    )
      fail('INVALID_JSON');
    for (const key of Object.keys(item)) {
      if (['__proto__', 'prototype', 'constructor'].includes(key)) fail('INVALID_JSON');
      check(item[key], depth + 1);
    }
    if (Array.isArray(item) && Object.keys(item).length !== item.length) fail('INVALID_JSON');
  }
  check(value, 0);
  const text = JSON.stringify(value);
  if (Buffer.byteLength(text) > maximum) fail('JSON_BOUND');
  return text;
}
function parsed(text, maximum = MAX_JSON) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > maximum) fail('JSON_BOUND');
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    fail('INVALID_JSON');
  }
  json(value, maximum);
  return value;
}
function validateBindings(value) {
  fields(value, ['gateway', 'plugins', 'adapters'], [], 'INVALID_BINDING');
  fields(
    value.gateway,
    ['mode', 'provider', 'protocol', 'model', 'version'],
    [],
    'INVALID_BINDING'
  );
  if (
    !['fixture', 'live', 'test'].includes(value.gateway.mode) ||
    Object.values(value.gateway).some((v) => !identifier(v))
  )
    fail('INVALID_BINDING');
  for (const kind of ['plugins', 'adapters']) {
    if (!Array.isArray(value[kind]) || value[kind].length > 32) fail('INVALID_BINDING');
    const seen = new Set();
    for (const item of value[kind]) {
      fields(
        item,
        kind === 'plugins'
          ? ['id', 'version', 'schemaVersion', 'contentSha256']
          : ['id', 'version'],
        kind === 'plugins' ? [] : ['contentSha256'],
        'INVALID_BINDING'
      );
      if (
        !identifier(item.id) ||
        !identifier(item.version) ||
        seen.has(item.id) ||
        (kind === 'plugins' && item.schemaVersion !== 'trusted-plugin@1') ||
        (item.contentSha256 !== undefined && !hash(item.contentSha256))
      )
        fail('INVALID_BINDING');
      seen.add(item.id);
    }
  }
}
function validateConfig(
  value,
  ordinary = false,
  protectedProfile = false,
  interaction = false,
  dynamicKnowledge = false,
  ownerClarification = false
) {
  fields(
    value,
    [],
    [
      'directResponses',
      'chartPromptRevision',
      'researchControl',
      'dailyBriefBudget',
      'toolMenu',
      'knowledgeQueryEffects',
      'researchProfile',
      'reasoningEffort',
      'requireReport',
      'reportDelivery',
      'hostProjection',
      'allowedTools',
      'allowedDocuments',
      'documentCatalog',
      'pdfSnapshot',
      'contextBytes',
      'contextWorkingSetBytes',
      'taskId',
      'workingInput',
      'publication',
      'taskTime',
      ...(ordinary ? ['ordinaryResponse'] : []),
      ...(interaction ? ['interaction'] : []),
      ...(protectedProfile ? ['documentProtection'] : [])
    ]
  );
  if (
    value.toolMenu !== undefined &&
    (!isResearchToolMenu(value.toolMenu) || protectedProfile || !Array.isArray(value.allowedTools))
  )
    fail('INVALID_RESEARCH_TOOL_MENU');
  if (
    value.directResponses !== undefined &&
    (value.directResponses !== true ||
      (ordinary && !ownerClarification) ||
      protectedProfile ||
      dynamicKnowledge ||
      value.publication !== 'publication@1' ||
      value.documentCatalog !== undefined ||
      value.pdfSnapshot !== undefined ||
      value.workingInput !== undefined)
  )
    fail('INVALID_DEFINITION');
  if (dynamicKnowledge !== (value.knowledgeQueryEffects !== undefined))
    fail('KNOWLEDGE_QUERY_SCOPE');
  if (value.knowledgeQueryEffects !== undefined) {
    validateKnowledgeQueryConfig(value.knowledgeQueryEffects);
    if (ordinary || protectedProfile) fail('KNOWLEDGE_QUERY_SCOPE');
  }
  if (
    value.researchControl !== undefined &&
    (value.researchControl !== RESEARCH_CONTROL ||
      protectedProfile ||
      (ordinary && !ownerClarification) ||
      value.requireReport !== false ||
      value.publication !== 'publication@1' ||
      !value.allowedTools?.includes('render_financial_chart'))
  )
    fail('INVALID_RESEARCH_CONTROL');
  if (
    value.dailyBriefBudget !== undefined &&
    (value.dailyBriefBudget !== DAILY_BRIEF_BUDGET ||
      protectedProfile ||
      ordinary ||
      value.requireReport !== false ||
      value.publication !== 'publication@1' ||
      value.researchControl !== undefined)
  )
    fail('INVALID_DAILY_BRIEF_BUDGET');
  if (
    value.chartPromptRevision !== undefined &&
    (value.chartPromptRevision !== INPUT_CHART_PROMPT_REVISION ||
      protectedProfile ||
      value.publication !== 'publication@1' ||
      !Array.isArray(value.allowedTools) ||
      !['read_supplied_chart_data', 'build_financial_chart'].every((name) =>
        value.allowedTools.includes(name)
      ))
  )
    fail('INVALID_DEFINITION');
  if (
    value.reasoningEffort !== undefined &&
    (!isReasoningEffort(value.reasoningEffort) ||
      protectedProfile ||
      value.publication !== 'publication@1')
  )
    fail('INVALID_DEFINITION');
  if (
    value.researchProfile !== undefined &&
    (!validResearchProfile(value.researchProfile) ||
      protectedProfile ||
      value.publication !== 'publication@1')
  )
    fail('INVALID_DEFINITION');
  if (protectedProfile) {
    if (value.documentCatalog !== undefined || value.pdfSnapshot !== undefined)
      fail('INVALID_PROTECTED_PROFILE');
    fields(value.documentProtection, ['authorityId', 'libraryId']);
    if (
      !identifier(value.documentProtection.authorityId) ||
      !identifier(value.documentProtection.libraryId) ||
      !Array.isArray(value.allowedDocuments) ||
      !value.allowedDocuments.length ||
      value.workingInput !== undefined ||
      value.ordinaryResponse !== undefined
    )
      fail('INVALID_PROTECTED_PROFILE');
  }
  if (value.documentCatalog !== undefined) {
    fields(value.documentCatalog, ['schemaVersion', 'id', 'sha256']);
    if (
      !['document-catalog@1', 'document-catalog@2'].includes(value.documentCatalog.schemaVersion) ||
      !identifier(value.documentCatalog.id) ||
      !hash(value.documentCatalog.sha256)
    )
      fail('INVALID_DEFINITION');
  }
  if (value.pdfSnapshot !== undefined) {
    const p = value.pdfSnapshot;
    fields(p, [
      'schemaVersion',
      'parser',
      'parserWorkerSha256',
      'originalSha256',
      'originalBytes',
      'snapshotSha256'
    ]);
    if (
      !['pdf-input-snapshot@1', 'pdf-input-snapshot@2'].includes(p.schemaVersion) ||
      p.parser !== 'pdf2json@4.1.0' ||
      !hash(p.parserWorkerSha256) ||
      !hash(p.originalSha256) ||
      !hash(p.snapshotSha256) ||
      !Number.isSafeInteger(p.originalBytes) ||
      p.originalBytes < 5 ||
      p.originalBytes > 1048576
    )
      fail('INVALID_DEFINITION');
  }
  if (value.taskTime !== undefined) validateTaskTime(value.taskTime);
  if (value.publication !== undefined && value.publication !== 'publication@1')
    fail('INVALID_DEFINITION');
  if (
    value.reportDelivery !== undefined &&
    (value.reportDelivery !== 'artifact-required@1' ||
      protectedProfile ||
      value.requireReport !== true ||
      value.publication !== 'publication@1')
  )
    fail('INVALID_DEFINITION');
  if (value.requireReport !== undefined && typeof value.requireReport !== 'boolean')
    fail('INVALID_DEFINITION');
  for (const key of ['allowedTools', 'allowedDocuments'])
    if (
      value[key] !== undefined &&
      (!Array.isArray(value[key]) ||
        (key === 'allowedDocuments' && !value[key].length) ||
        value[key].length > 64 ||
        new Set(value[key]).size !== value[key].length ||
        value[key].some((v) => !identifier(v)))
    )
      fail('INVALID_DEFINITION');
  if (
    value.hostProjection !== undefined &&
    !['host-results@1', 'host-results@2', 'host-results@3'].includes(value.hostProjection)
  )
    fail('INVALID_DEFINITION');
  if (
    value.contextWorkingSetBytes !== undefined &&
    (!Number.isSafeInteger(value.contextWorkingSetBytes) ||
      value.contextWorkingSetBytes < 1 ||
      value.contextWorkingSetBytes > 1048576)
  )
    fail('INVALID_DEFINITION');
  if (
    value.contextBytes !== undefined &&
    (!Number.isSafeInteger(value.contextBytes) ||
      value.contextBytes < 1 ||
      value.contextBytes > 1048576)
  )
    fail('INVALID_DEFINITION');
  if (value.taskId !== undefined && value.taskId !== null && !identifier(value.taskId))
    fail('INVALID_DEFINITION');
  if (value.workingInput !== undefined) {
    fields(value.workingInput, [], ['memoryLibraryId', 'compaction']);
    if (
      value.workingInput.memoryLibraryId !== undefined &&
      !identifier(value.workingInput.memoryLibraryId)
    )
      fail('INVALID_DEFINITION');
    if (value.workingInput.compaction !== undefined) {
      const c = value.workingInput.compaction;
      fields(
        c,
        ['thresholdBytes', 'version'],
        ['summaryTimeoutMs', 'maxSummaryRounds', 'encodedMaxBytes']
      );
      if (
        !Number.isSafeInteger(c.thresholdBytes) ||
        c.thresholdBytes < 1 ||
        c.thresholdBytes > 1048576 ||
        !identifier(c.version) ||
        (c.summaryTimeoutMs !== undefined &&
          (!Number.isSafeInteger(c.summaryTimeoutMs) ||
            c.summaryTimeoutMs < 1 ||
            c.summaryTimeoutMs > 120000))
      )
        fail('INVALID_DEFINITION');
      if (
        ['gateway-history-compaction@2', 'gateway-history-compaction@3'].includes(c.version)
          ? !Number.isSafeInteger(c.maxSummaryRounds) ||
            c.maxSummaryRounds < 1 ||
            c.maxSummaryRounds > 24
          : c.maxSummaryRounds !== undefined
      )
        fail('INVALID_DEFINITION');
      if (
        c.version === 'gateway-history-compaction@3'
          ? c.encodedMaxBytes !== null &&
            (!Number.isSafeInteger(c.encodedMaxBytes) ||
              c.encodedMaxBytes < 1 ||
              c.encodedMaxBytes > 1048576)
          : c.encodedMaxBytes !== undefined
      )
        fail('INVALID_DEFINITION');
    }
  }
}
function definitionBytes(
  value,
  ordinary = false,
  protectedProfile = false,
  interaction = false,
  dynamicKnowledge = false
) {
  fields(value, [
    'question',
    'grantId',
    'bindings',
    'limits',
    'rootLimits',
    'deadlineAt',
    'config'
  ]);
  if (
    typeof value.question !== 'string' ||
    !value.question.trim() ||
    (value.config?.hostProjection === undefined && Buffer.byteLength(value.question) > 16000) ||
    !identifier(value.grantId) ||
    !Number.isSafeInteger(value.deadlineAt) ||
    value.deadlineAt < 1
  )
    fail('INVALID_DEFINITION');
  fields(value.limits, ['maxRounds', 'maxTools', 'timeoutMs']);
  fields(value.rootLimits, ['model', 'tool']);
  for (const [key, n] of Object.entries(value.limits))
    if (!Number.isSafeInteger(n) || n < 1 || n > (key === 'timeoutMs' ? 3600000 : 1000))
      fail('INVALID_DEFINITION');
  for (const n of Object.values(value.rootLimits))
    if (!Number.isSafeInteger(n) || n < 1 || n > 1000) fail('INVALID_DEFINITION');
  if (
    !protectedProfile &&
    value.bindings?.adapters?.some(
      (x) => x.id === 'document-revocation' || x.version === DOCUMENT_REVOCATION_PROFILE
    )
  )
    fail('INVALID_PROTECTED_PROFILE');
  if (
    protectedProfile &&
    (value.bindings?.gateway?.mode === 'live' ||
      value.bindings?.plugins?.length ||
      !value.bindings?.adapters?.some(
        (x) => x.id === 'document-revocation' && x.version === DOCUMENT_REVOCATION_PROFILE
      ))
  )
    fail('PROTECTED_EXECUTION_DISABLED');
  validateBindings(value.bindings);
  const ownerClarification = hasOwnerClarification(value.bindings);
  if (
    ownerClarification &&
    (!ordinary ||
      interaction ||
      !hasResponseComposition(value.bindings) ||
      value.bindings.gateway?.mode !== 'live' ||
      value.config?.publication !== 'publication@1' ||
      value.config?.requireReport !== false ||
      value.config?.pdfSnapshot !== undefined ||
      value.config?.documentCatalog !== undefined ||
      !value.config?.allowedTools?.includes('ask_response'))
  )
    fail('INVALID_ORDINARY_RESPONSE');
  validateConfig(
    value.config,
    ordinary,
    protectedProfile,
    interaction,
    dynamicKnowledge,
    ownerClarification
  );
  if (interaction) validateInteractionDefinition(value);
  else validateResponseProfile(value, ordinary);
  return json(value, 65536);
}
function checkpointBytes(value, terminal = false, ordinary = false, interaction = false) {
  validateSessionCheckpoint(value, { terminal, ordinary, interaction });
  return json(value, MAX_CHECKPOINT_JSON);
}
function validateRunRoot(row, root, definition, snapshot) {
  validateControlObservations(snapshot, row.run_id);
  if (!root) fail('CORRUPT_ROOT');
  if (
    !['active', 'completed', 'failed', 'cancelled'].includes(row.status) ||
    !['active', 'completed', 'failed', 'cancelled'].includes(root.status) ||
    (row.status === 'active') === (snapshot.phase === 'terminal') ||
    (snapshot.phase === 'terminal' && snapshot.status !== row.status) ||
    definition.grantId !== root.grant_id ||
    definition.deadlineAt > root.deadline_at ||
    definition.rootLimits.model !== root.model_limit ||
    definition.rootLimits.tool !== root.tool_limit ||
    !Number.isSafeInteger(root.model_used) ||
    !Number.isSafeInteger(root.tool_used) ||
    root.model_used < 0 ||
    root.tool_used < 0 ||
    root.model_used > root.model_limit ||
    root.tool_used > root.tool_limit
  )
    fail('CORRUPT_SESSION_STATE');
}
function safeExistingDirectory(directory) {
  const path = resolveStorageDirectory(directory);
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync(path) !== path)
    fail('UNSAFE_SESSION_DIRECTORY');
  return path;
}
function safeFile(path, required = false) {
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) fail('UNSAFE_SESSION_FILE');
    return stat;
  } catch (error) {
    if (!required && error.code === 'ENOENT') return null;
    throw error;
  }
}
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
function hasControlTable(connection) {
  return connection.hasTable('session_control_facts');
}
function controlFactFrom(connection, runId) {
  return runSessionEffectsSync(connection, controlFactFromEffects(connection, runId));
}
function* controlFactFromEffects(connection, runId) {
  if (!hasControlTable(connection)) return null;
  const item = yield ['row', 'SELECT * FROM session_control_facts WHERE run_id=$1', runId];
  if (!item) return null;
  const f = parsed(item.fact, 8192);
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
  const row = yield ['row', 'SELECT * FROM runs WHERE run_id=$1', runId],
    root = row && (yield ['row', 'SELECT * FROM roots WHERE root_id=$1', row.root_id]);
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
    f.definitionHash !== digest(canonical(parsed(row.definition, 65536))) ||
    f.terminalCheckpointHash !== digest(canonical(parsed(row.snapshot, MAX_CHECKPOINT_JSON))) ||
    canonical(f.rootUsage) !== canonical({ model: root.model_used, tool: root.tool_used })
  )
    fail('INVALID_CONTROL_FACT');
  return structuredClone(f);
}
// Optional immutable Child observations. Runs remain the only lifecycle state owner.
const childOperationSchema = `CREATE TABLE child_operation_receipts (parent_run_id TEXT NOT NULL REFERENCES runs(run_id), call_id TEXT NOT NULL, child_run_id TEXT NOT NULL REFERENCES runs(run_id), fact TEXT NOT NULL, PRIMARY KEY(parent_run_id,call_id)) STRICT`;
const childOperationCallId = (value) =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 200 &&
  !/[\u0000-\u001f]/.test(value);
function hasChildOperationTable(connection) {
  return connection.hasTable('child_operation_receipts');
}
function childOperationFactFrom(connection, parentRunId, callId) {
  return runSessionEffectsSync(
    connection,
    childOperationFactFromEffects(connection, parentRunId, callId)
  );
}
function* childOperationFactFromEffects(connection, parentRunId, callId) {
  if (!hasChildOperationTable(connection)) return null;
  const item = yield [
    'row',
    'SELECT * FROM child_operation_receipts WHERE parent_run_id=$1 AND call_id=$2',
    parentRunId,
    callId
  ];
  if (!item) return null;
  const f = parsed(item.fact, MAX_CHECKPOINT_JSON);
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
  const parent = yield ['row', 'SELECT * FROM runs WHERE run_id=$1', parentRunId],
    child = yield ['row', 'SELECT * FROM runs WHERE run_id=$1', item.child_run_id];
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
    parsed(parent.snapshot, MAX_CHECKPOINT_JSON)
      .messages?.flatMap((m) => m.calls ?? [])
      .filter((c) => c.id === callId) ?? [];
  const childDefinition = parsed(child.definition, 65536);
  if (
    !childOperationCallId(callId) ||
    f.call.id !== callId ||
    !['spawn_child', 'inspect_child', 'cancel_child'].includes(f.call.name) ||
    !object(f.call.arguments) ||
    calls.length !== 1 ||
    canonical(calls[0]) !== canonical(f.call) ||
    f.requestHash !== digest(canonical(f.call)) ||
    f.parentDefinitionHash !== digest(canonical(parsed(parent.definition, 65536))) ||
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
function hasProtectedSemantics(value) {
  if (!value || typeof value !== 'object') return false;
  if (
    (value.id === 'document-revocation' && value.version === DOCUMENT_REVOCATION_PROFILE) ||
    Object.hasOwn(value, 'documentProtection') ||
    [
      'protected-query-fact@1',
      'protected-source-binding@1',
      'document-authority@1',
      'protected-document@1',
      'tool-host-protected@1',
      'protected-output@1',
      'protected-output@2',
      'protected-artifact@1',
      'protected-artifact-root@1',
      'protected-artifact-revision@1',
      'protected-artifact-revision@2'
    ].includes(value.schemaVersion)
  )
    return true;
  return Object.values(value).some(hasProtectedSemantics);
}

// SQLite uses short synchronous transactions. PostgreSQL is always asynchronous.
export function openSession(options) {
  return openSessionOwner(options);
}

// This owner is for production paths already qualified to await every effect.
// Missing coverage fails closed; it never opens a compatibility Writer.
export function openNativePostgresSession(options) {
  if (!options?.postgres) fail('POSTGRES_CONFIG');
  return openSessionOwner(options);
}

// Mutate the existing owner only; cancellation must never materialize a missing run.
export function cancelExistingPostgresSession({ directory, profile, postgres, runId, reference }) {
  if (postgres === undefined) fail('POSTGRES_CONFIG');
  if (!identifier(runId)) fail('INVALID_RUN_ID');
  return openSessionOwner(
    { directory, profile, postgres, existingOnly: true },
    { kind: 'cancel', runId, reference }
  );
}

export function receiveExistingPostgresResponse({ directory, profile, postgres, input }) {
  if (postgres === undefined) fail('POSTGRES_CONFIG');
  return openSessionOwner(
    { directory, profile, postgres, existingOnly: true },
    { kind: 'response', input }
  );
}

// Read the profile, schedule occurrence and run in the same MVCC snapshot.
export function inspectExistingPostgresSession({ directory, profile, postgres, runId, reference }) {
  if (postgres === undefined) fail('POSTGRES_CONFIG');
  if (!identifier(runId)) fail('INVALID_RUN_ID');
  return openSessionOwner(
    { directory, profile, postgres, readOnly: true, existingOnly: true },
    { kind: 'inspect', runId, reference }
  );
}

// Operator inspection reads the original Session owner and its receipt in
// one snapshot. This never admits work or materializes a scheduled run.
export function readExistingPostgresControl({ directory, profile, postgres, runId }) {
  if (postgres === undefined) fail('POSTGRES_CONFIG');
  if (!identifier(runId)) fail('INVALID_RUN_ID');
  return openSessionOwner(
    { directory, profile, postgres, readOnly: true, existingOnly: true },
    { kind: 'control', runId }
  );
}

export function readExistingPostgresPublication({
  directory,
  profile,
  postgres,
  runId,
  includeParts = false
}) {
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
  } = {},
  operation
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
  const encodeDefinition = (value) =>
    definitionBytes(value, ordinary, protectedProfile, interaction, dynamicKnowledge);
  const encodeCheckpoint = (value, terminal = false) => {
    let checked = value;
    if (protectedProfile && value?.host?.schemaVersion === 'tool-host-protected@1') {
      validateProtectedHostSnapshot(value.host, value.host.protection);
      checked = structuredClone(value);
      checked.host = null;
      const csv = (call, result) => {
        validateProtectedCsvResult(call, result, value.host.protection);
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
      const pairedCsv = new Map();
      let pending = [],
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
              checked.working.messages[i] = { ...message, result: csv(call, message.result) };
            }
            index++;
          }
        }
      }
    }
    if (hasProtectedSemantics(checked)) fail('INVALID_PROTECTED_CHECKPOINT');
    return checkpointBytes(value, terminal, ordinary, interaction);
  };
  function authorityFrom(connection) {
    return runSessionEffectsSync(connection, authorityFromEffects());
  }
  function* authorityFromEffects() {
    return validateDocumentAuthorityRows(yield ['rows', DOCUMENT_AUTHORITY_ROWS_SQL], parsed);
  }
  function* grantFromEffects(connection, documentId) {
    const row = yield ['row', 'SELECT * FROM document_grants WHERE document_id=$1', documentId];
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
  function queryHash(query) {
    if (typeof query !== 'string' || !query.trim() || Buffer.byteLength(query) > 512)
      fail('INVALID_PROTECTED_QUERY');
    return digest(JSON.stringify({ query, limit: 2 }));
  }
  function queryValue(fact) {
    return {
      candidates: fact.candidates.map(({ documentId, page, score }) => ({
        documentId,
        page,
        score
      })),
      acquired: false
    };
  }
  function* queryFactFromEffects(connection, item, current = false) {
    const fact = parsed(item.fact, 4096);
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
      row = yield ['row', 'SELECT * FROM runs WHERE run_id=$1', item.run_id];
    if (!row) fail('PROTECTED_SCOPE_MISMATCH');
    const definition = parsed(row.definition, 65536);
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
        !definition.config.allowedDocuments.includes(candidate.documentId) ||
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
  function* validateProtectedDatabaseEffects(connection) {
    const rows = yield ['rows', DOCUMENT_AUTHORITY_ROWS_SQL];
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
      grants = yield ['rows', 'SELECT document_id FROM document_grants ORDER BY document_id'];
    if (grants.length !== 2 || grants.map((x) => x.document_id).join(',') !== 'atlas-a,atlas-b')
      fail('CORRUPT_DOCUMENT_GRANT');
    for (const g of grants) yield* grantFromEffects(connection, g.document_id);
    for (const row of yield ['rows', 'SELECT * FROM runs']) {
      const definition = parsed(row.definition, 65536),
        snapshot = parsed(row.snapshot, MAX_CHECKPOINT_JSON);
      encodeDefinition(definition);
      encodeCheckpoint(snapshot, row.status !== 'active');
      validateRuntimeCheckpoint(snapshot, definition);
      validateRunRoot(
        row,
        yield ['row', 'SELECT * FROM roots WHERE root_id=$1', row.root_id],
        definition,
        snapshot
      );
      validateProtectedSessionView(row, { definition, snapshot }, authority);
    }
    for (const item of yield ['rows', 'SELECT * FROM protected_query_facts'])
      yield* queryFactFromEffects(connection, item);
    for (const output of yield ['rows', 'SELECT * FROM protected_outputs']) {
      const row = yield ['row', 'SELECT * FROM runs WHERE run_id=$1', output.run_id];
      if (!row) fail('PROTECTED_SCOPE_MISMATCH');
      validateProtectedOutputFact(parsed(output.fact, PROTECTED_OUTPUT_BYTES), {
        profile: DOCUMENT_REVOCATION_PROFILE,
        authorityId: authority.authorityId,
        libraryId: authority.libraryId,
        rootId: row.root_id,
        runId: row.run_id
      });
    }
    for (const row of yield ['rows', 'SELECT * FROM protected_dependencies']) {
      const run = yield ['row', 'SELECT * FROM runs WHERE run_id=$1', row.run_id];
      if (!run) fail('PROTECTED_SCOPE_MISMATCH');
      const fact = parsed(row.fact, 4096),
        grant = yield* grantFromEffects(connection, fact.documentId);
      validateProtectedSourceBinding(fact, authority, grant.manifest);
      if (
        row.result_ref !== fact.resultRef ||
        !parsed(run.definition, 65536).config.allowedDocuments.includes(fact.documentId)
      )
        fail('PROTECTED_SCOPE_MISMATCH');
    }
  }
  function* scheduleFactEffects(connection, scheduleId) {
    const row = yield [
      'row',
      'SELECT * FROM schedule_definitions WHERE schedule_id=$1',
      scheduleId
    ];
    if (!row) fail('UNKNOWN_SCHEDULE');
    const envelope = parsed(row.envelope, 131072);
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
    const occurrence = yield [
      'row',
      'SELECT * FROM schedule_occurrences WHERE schedule_id=$1',
      scheduleId
    ];
    if (
      !occurrence ||
      !['confirmed', 'materialized', 'missed', 'cancelled', 'revoked'].includes(occurrence.state)
    )
      fail('CORRUPT_SCHEDULE');
    if (
      occurrence.state === 'confirmed'
        ? occurrence.decided_at !== null || occurrence.run_id !== null
        : !Number.isSafeInteger(occurrence.decided_at) || occurrence.decided_at < row.confirmed_at
    )
      fail('CORRUPT_SCHEDULE');
    if (
      (occurrence.state === 'materialized' && occurrence.run_id === null) ||
      (occurrence.state === 'missed' && occurrence.run_id !== null)
    )
      fail('CORRUPT_SCHEDULE');
    if (
      occurrence.state === 'missed' &&
      occurrence.decided_at <
        Date.parse(envelope.schedule.scheduledInstant) + envelope.schedule.maxLatenessMs
    )
      fail('CORRUPT_SCHEDULE');
    if (occurrence.run_id === null && occurrence.materialized_at !== null) fail('CORRUPT_SCHEDULE');
    if (occurrence.run_id !== null) {
      const due = Date.parse(envelope.schedule.scheduledInstant);
      if (
        !Number.isSafeInteger(occurrence.materialized_at) ||
        occurrence.materialized_at < due ||
        occurrence.materialized_at >= due + envelope.schedule.maxLatenessMs ||
        occurrence.decided_at < occurrence.materialized_at
      )
        fail('CORRUPT_SCHEDULE');
      if (occurrence.run_id !== prepared.runId) fail('CORRUPT_SCHEDULE');
      const run = yield ['row', 'SELECT * FROM runs WHERE run_id=$1', occurrence.run_id];
      if (
        !run ||
        run.parent_run_id !== null ||
        run.root_id !== run.run_id ||
        scheduleCanonical(parsed(run.definition, 65536)) !== scheduleCanonical(envelope.definition)
      )
        fail('CORRUPT_SCHEDULE');
      const snapshot = parsed(run.snapshot, MAX_CHECKPOINT_JSON);
      encodeCheckpoint(snapshot, snapshot.phase === 'terminal');
      validateRuntimeCheckpoint(snapshot, envelope.definition);
      validateRunRoot(
        run,
        yield ['row', 'SELECT * FROM roots WHERE root_id=$1', run.root_id],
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
  function* validateScheduleDatabaseEffects(connection) {
    for (const row of yield ['rows', 'SELECT schedule_id FROM schedule_definitions'])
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
  function validateSchema(connection) {
    const version = connection.row('PRAGMA user_version').user_version;
    const app = connection.row('PRAGMA application_id').application_id;
    const actual = connection
      .rows("SELECT sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name")
      .map((row) => row.sql);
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
      app !== APP_ID ||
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
  function validateContents(connection, version) {
    return runSessionEffectsSync(connection, validateContentsEffects(connection, version));
  }
  function* validateContentsEffects(connection, version) {
    yield* validateKnowledgeQueryDatabaseEffects(connection);
    yield* validateResearchDeliveryDatabaseEffects(connection);
    if (hasControlTable(connection))
      for (const row of yield ['scan', 'SELECT run_id FROM session_control_facts'])
        yield* controlFactFromEffects(connection, row.run_id);
    if (hasChildOperationTable(connection))
      for (const row of yield [
        'scan',
        'SELECT parent_run_id,call_id FROM child_operation_receipts'
      ])
        yield* childOperationFactFromEffects(connection, row.parent_run_id, row.call_id);
    dynamicKnowledge = version === 7;
    interaction = version === 6;
    ordinary = version === 3 || interaction;
    if (protectedProfile) yield* validateProtectedDatabaseEffects(connection);
    if (scheduled) yield* validateScheduleDatabaseEffects(connection);
    // Admission (including a hot-journal isolated copy) rejects cross-profile semantics.
    for (const row of yield ['scan', 'SELECT * FROM runs']) {
      if (dynamicKnowledge) encodeDefinition(parsed(row.definition, 65536));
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
      const definition = parsed(row.definition, 65536),
        snapshot = parsed(row.snapshot, MAX_CHECKPOINT_JSON);
      encodeDefinition(definition);
      encodeCheckpoint(snapshot, snapshot.phase === 'terminal');
      if (ordinary) {
        validateRuntimeCheckpoint(snapshot, definition);
        validateRunRoot(
          row,
          yield ['row', 'SELECT * FROM roots WHERE root_id=$1', row.root_id],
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
            yield ['rows', INTERACTION_ROWS_SQL, row.run_id],
            state,
            parsed
          );
        else validateStoredResponse(yield ['row', RESPONSE_ROW_SQL, row.run_id], state, parsed);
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
  async function openLocal() {
    directory = readOnly ? safeExistingDirectory(directory) : await ensureSafeDirectory(directory);
    const filename = join(directory, 'session.sqlite');
    const paths = ['', '-journal', '-wal', '-shm'].map((suffix) => filename + suffix);
    for (const path of paths) safeFile(path);
    if (readOnly && paths.slice(1).some((path) => safeFile(path)))
      fail('SESSION_READ_SIDECAR_UNSUPPORTED');
    let fresh = false;
    if (!safeFile(filename)) {
      if (readOnly || existingOnly) fail('SESSION_NOT_FOUND');
      if (paths.slice(1).some((path) => safeFile(path))) fail('ORPHAN_SESSION_SIDECAR');
      const handle = openSync(filename, 'wx', 0o600);
      closeSync(handle);
      fresh = true;
    } else {
      const handle = openSync(filename, 'r');
      try {
        const bytes = Buffer.alloc(16);
        if (readSync(handle, bytes, 0, 16, 0) !== 16 || bytes.toString() !== 'SQLite format 3\0')
          fail('UNSUPPORTED_SESSION_SCHEMA');
      } finally {
        closeSync(handle);
      }
    }
    let db, identity, recovery;
    try {
      // An unrelated database must not undergo writable recovery before schema admission.
      if (!fresh && !readOnly) {
        try {
          const reader = new DatabaseSync(filename, { readOnly: true, timeout: 1000 });
          try {
            validateSchema(localRows(reader));
          } finally {
            reader.close();
          }
        } catch (error) {
          if (error.errcode !== 776) throw error;
          recovery = prepareSessionRecovery({
            filename,
            validateSchema: (connection) => validateSchema(localRows(connection))
          });
        }
      }
      recovery?.assertCurrent();
      recovery?.originalStarting();
      db = localRows(new DatabaseSync(filename, { timeout: 1000, readOnly }));
      safeExistingDirectory(directory);
      identity = safeFile(filename, true);
      if (fresh) {
        db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; BEGIN IMMEDIATE');
        try {
          for (const schema of scheduled
            ? [...schemas, ...scheduleSchemas]
            : protectedProfile
              ? [...schemas, ...protectedSchemas]
              : interaction
                ? [...schemas, interactionSchema]
                : ordinary
                  ? [...schemas, responseSchema]
                  : schemas)
            db.exec(schema);
          db.exec(
            `PRAGMA application_id=${APP_ID}; PRAGMA user_version=${scheduled ? 5 : protectedProfile ? 4 : interaction ? 6 : ordinary ? 3 : dynamicKnowledge ? 7 : SCHEMA_VERSION}; COMMIT`
          );
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      }
      validateSchema(db);
      if (!readOnly)
        db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=1000; PRAGMA synchronous=FULL');
      recovery?.complete();
      recovery = undefined;
    } catch (error) {
      db?.close();
      throw recovery ? recovery.failed(error) : error;
    }
    function ready() {
      if (readOnly && paths.slice(1).some((path) => safeFile(path)))
        fail('SESSION_READ_SIDECAR_UNSUPPORTED');
      if (closed) fail('SESSION_CLOSED');
      safeExistingDirectory(directory);
      for (const path of paths) safeFile(path, path === filename);
      const current = safeFile(filename, true);
      if (current.ino !== identity.ino || current.dev !== identity.dev)
        fail('SESSION_FILE_REPLACED');
    }
    function transaction(operation) {
      ready();
      db.exec(readOnly ? 'BEGIN' : 'BEGIN IMMEDIATE');
      try {
        const value = operation();
        if (value && typeof value.then === 'function') fail('ASYNC_TRANSACTION_REFUSED');
        db.exec('COMMIT');
        return value;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }
    return { db, transaction };
  }
  const viewValidators = {
    definition(bytes) {
      const definition = parsed(bytes, 65536);
      encodeDefinition(definition);
      return definition;
    },
    snapshot(bytes) {
      const snapshot = parsed(bytes, MAX_CHECKPOINT_JSON);
      encodeCheckpoint(snapshot, snapshot.phase === 'terminal');
      return snapshot;
    },
    correspondence: validateRunRoot
  };
  const cancelledCheckpointBytes = createCancelledCheckpointEncoder({
    parse: parsed,
    encode: encodeCheckpoint,
    maximumBytes: MAX_CHECKPOINT_JSON
  });
  const asyncView = async (tx, row) => {
    if (protectedProfile)
      return await readProtectedSessionViewAsync(tx, row, {
        validators: viewValidators,
        parse: parsed,
        validateCheckpoint: validateRuntimeCheckpoint
      });
    return await readSessionRowViewAsync(tx, row, viewValidators, async (tx, _row, state) => {
      if (ordinary) {
        validateRuntimeCheckpoint(state.snapshot, state.definition);
        await readSessionResponseAsync(tx, state, { interaction, parse: parsed });
      }
    });
  };
  async function validatePostgresContents(tx, tables, version) {
    const metadata = {
      dialect: 'postgres',
      profileVersion: version,
      hasTable: (name) => tables.includes(name)
    };
    await runSessionEffectsAsync(tx, validateContentsEffects(metadata, version));
    return metadata;
  }
  let db, transaction;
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
        { profileVersions, readOnly },
        async (tx, tables, version) => {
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
    const ownerOptions = { kind: 'session', profileVersion: expected, readOnly, existingOnly };
    let metadata;
    const inspect = async (tx, tables, version) => {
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
    transaction = db.transaction;
  } else {
    ({ db, transaction } = await openLocal());
  }
  const observe = postgres === undefined ? transaction : db.consistentRead;
  function* getRunEffects(runId) {
    if (!identifier(runId)) fail('INVALID_RUN_ID');
    const row = yield ['row', 'SELECT * FROM runs WHERE run_id=$1', runId];
    if (!row) fail('UNKNOWN_RUN');
    return row;
  }
  const getRun = (runId) => runSessionEffectsSync(db, getRunEffects(runId));
  const getRoot = (rootId) => {
    const row = db.row('SELECT * FROM roots WHERE root_id=$1', rootId);
    if (!row) fail('CORRUPT_ROOT');
    return row;
  };
  function validateViewProfile(row, state) {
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
  function view(row) {
    return readSessionRowViewSync(db, row, viewValidators, validateViewProfile);
  }
  function interactionFacts(row, state) {
    const slots = db.rows(INTERACTION_ROWS_SQL, row.run_id);
    return validateStoredInteractions(slots, state ?? view(row), parsed);
  }
  function responseFacts(row, state) {
    if (!ordinary) fail('ORDINARY_PROFILE_REQUIRED');
    if (interaction) return interactionFacts(row, state).at(-1) ?? null;
    const slot = db.row(RESPONSE_ROW_SQL, row.run_id);
    return validateStoredResponse(slot, state ?? view(row), parsed);
  }
  function validateResponseInput(input) {
    if (
      !object(input) ||
      Object.keys(input).sort().join(',') !== 'questionId,responseId,runId,text'
    )
      fail('INVALID_ORDINARY_RESPONSE');
    for (const key of ['runId', 'questionId', 'responseId']) responseId(input[key]);
    responseText(input.text);
  }
  function responseTable() {
    return interaction ? 'human_interactions' : 'ordinary_responses';
  }
  function* responseReuseEffects(input) {
    if (!ordinary) fail('ORDINARY_PROFILE_REQUIRED');
    const existing = yield [
      'row',
      `SELECT run_id,question_id FROM ${responseTable()} WHERE response_id=$1`,
      input.responseId
    ];
    if (existing && (existing.run_id !== input.runId || existing.question_id !== input.questionId))
      fail('RESPONSE_ID_CONFLICT');
    return existing;
  }
  function* responseHistoryEffects(row, state) {
    if (!ordinary) fail('ORDINARY_PROFILE_REQUIRED');
    return interaction
      ? validateStoredInteractions(yield ['rows', INTERACTION_ROWS_SQL, row.run_id], state, parsed)
      : [validateStoredResponse(yield ['row', RESPONSE_ROW_SQL, row.run_id], state, parsed)].filter(
          Boolean
        );
  }
  function displayResponseHistory(facts, state) {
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
  function confirmResponseFact(facts, call, result) {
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
  function* receiveResponseEffects(row, state, input, existing) {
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
      (yield ['row', 'SELECT * FROM roots WHERE root_id=$1', row.root_id]) ?? null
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
  function originalResponseState(state, expected, phase) {
    if (
      state.snapshot.phase !== phase ||
      responseCanonical(state.snapshot) !== responseCanonical(expected)
    )
      fail('STALE_RESPONSE_CHECKPOINT');
    return state;
  }
  function active(row, root = getRoot(row.root_id)) {
    if (!root) fail('CORRUPT_ROOT');
    if (row.status === 'cancelled' || root.status === 'cancelled') fail('RUN_CANCELLED');
    if (row.status !== 'active' || root.status !== 'active') fail('RUN_TERMINAL');
    return root;
  }
  function checkWriter(row, root, owner, fence, checkDeadline = true) {
    if (!root) fail('CORRUPT_ROOT');
    if (row.status === 'cancelled' || root.status === 'cancelled') fail('RUN_CANCELLED');
    if (row.status !== 'active' || root.status !== 'active') fail('RUN_TERMINAL');
    const time = now();
    if (row.owner !== owner || row.fence !== fence || row.lease_until <= time) fail('STALE_WRITER');
    if (
      checkDeadline &&
      Math.min(root.deadline_at, parsed(row.definition, 65536).deadlineAt) <= time
    )
      fail('DEADLINE_EXPIRED');
    return row;
  }
  function writer(runId, owner, fence, checkDeadline = true) {
    const row = getRun(runId);
    return checkWriter(row, getRoot(row.root_id), owner, fence, checkDeadline);
  }
  async function withPostgresSessionOperation(readOnly, effect) {
    if (closed) fail('SESSION_CLOSED');
    return withExistingPostgresSession(
      postgres,
      { profileVersion: db.profileVersion, readOnly },
      (tx) => {
        if (closed) fail('SESSION_CLOSED');
        return effect(tx);
      }
    );
  }
  function withExistingPostgresRun(runId, effect, readOnly = false) {
    return withPostgresSessionOperation(readOnly, async (tx) => {
      const row = await runSessionEffectsAsync(tx, getRunEffects(runId));
      return effect(tx, row);
    });
  }
  async function withClaimedPostgresWriter(runId, owner, fence, checkDeadline, effect) {
    return await withExistingPostgresRun(runId, async (tx, row) => {
      const root = (await tx.query('SELECT * FROM roots WHERE root_id=$1', [row.root_id])).rows[0];
      checkWriter(row, root, owner, fence, checkDeadline);
      return await effect(tx, row, root);
    });
  }
  function validateCheckpointTransition(row, snapshot, readView) {
    const proof = snapshot.result?.validation;
    if (proof?.schemaVersion === ORIGINAL_READ_CORRECTION) {
      const prior = parsed(row.snapshot, MAX_CHECKPOINT_JSON);
      const definition = parsed(row.definition, 65536);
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
        snapshot.result.dispatched !== false ||
        snapshot.result.callId !== call.id ||
        snapshot.toolsDispatched !== prior.toolsDispatched ||
        canonical(snapshot.proposal) !== canonical(prior.proposal) ||
        canonical(snapshot.host) !== canonical(prior.host)
      ) {
        fail('ORIGINAL_READ_CORRECTION_TRANSITION');
      }
    }
    if (proof?.schemaVersion === 'builtin-report-reference-validation@1') {
      const prior = parsed(row.snapshot, MAX_CHECKPOINT_JSON),
        definition = parsed(row.definition, 65536),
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
        snapshot.result.dispatched !== false ||
        snapshot.result.callId !== call.id
      )
        fail('REFERENCE_CORRECTION_TRANSITION');
    }
    if (snapshot.result?.deliveryAssessment) {
      const prior = parsed(row.snapshot, MAX_CHECKPOINT_JSON),
        call = prior.proposal?.calls?.[prior.cursor];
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
    const previous = parsed(row.snapshot, MAX_CHECKPOINT_JSON);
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
      const call = previous.proposal.calls[0];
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
  function publicationScope(row, state = view(row)) {
    if (row.parent_run_id !== null || row.root_id !== row.run_id)
      fail('PUBLICATION_SCOPE_MISMATCH');
    const bound = state.definition.bindings.adapters.find(
      (item) => item.id === PUBLICATION_BINDING.id
    );
    if (canonical(bound) !== canonical(PUBLICATION_BINDING)) fail('PUBLICATION_BINDING_MISMATCH');
    return state;
  }
  function* protectedScopeEffects(row) {
    if (!protectedProfile) fail('DOCUMENT_PROFILE_REQUIRED');
    const authority = yield* authorityFromEffects(),
      definition = parsed(row.definition, 65536);
    encodeDefinition(definition);
    validateProtectedSessionScope(row, definition, authority);
    return { authority, definition };
  }
  function currentDependencies(row) {
    return runSessionEffectsSync(db, currentDependenciesEffects(db, row));
  }
  function* currentDependenciesEffects(connection, row) {
    if (!protectedProfile) return [];
    const { authority, definition } = yield* protectedScopeEffects(row),
      dependencies = yield [
        'rows',
        'SELECT * FROM protected_dependencies WHERE run_id=$1 ORDER BY result_ref',
        row.run_id
      ];
    const hints = yield [
      'rows',
      'SELECT * FROM protected_query_facts WHERE run_id=$1 ORDER BY call_id',
      row.run_id
    ];
    if (hints.length > definition.limits.maxTools) fail('PROTECTED_QUERY_LIMIT');
    for (const hint of hints) yield* queryFactFromEffects(connection, hint, true);
    if (dependencies.length > 4) fail('PROTECTED_DEPENDENCY_LIMIT');
    const facts = [];
    for (const item of dependencies) {
      const fact = parsed(item.fact, 4096),
        grant = yield* grantFromEffects(connection, fact.documentId);
      validateProtectedSourceBinding(fact, authority, grant.manifest);
      if (
        item.result_ref !== fact.resultRef ||
        !definition.config.allowedDocuments.includes(fact.documentId)
      )
        fail('PROTECTED_SCOPE_MISMATCH');
      if (grant.status !== 'allowed') fail('DOCUMENT_REVOKED');
      facts.push(fact);
    }
    return facts;
  }
  function* initializeDocumentLibraryEffects(connection, manifests) {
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
  function* verifyProtectedQueryResultEffects(connection, row, call, value) {
    if (!protectedProfile) fail('DOCUMENT_PROFILE_REQUIRED');
    const runId = row.run_id;
    yield* currentDependenciesEffects(connection, row);
    fields(call, ['id', 'name', 'arguments'], [], 'INVALID_PROTECTED_QUERY');
    fields(call.arguments, ['query'], [], 'INVALID_PROTECTED_QUERY');
    if (call.name !== 'search_pages' || !identifier(call.id)) fail('INVALID_PROTECTED_QUERY');
    const item = yield [
      'row',
      'SELECT * FROM protected_query_facts WHERE run_id=$1 AND call_id=$2',
      runId,
      call.id
    ];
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
  function* readProtectedOutputEffects(connection, row, request, proof) {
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
      record = JSON.parse(proof.revisionBytes);
    } catch {
      fail('INVALID_PROTECTED_READ');
    }
    if (!Array.isArray(record.dependencies) || record.dependencies.length > 4)
      fail('INVALID_PROTECTED_READ');
    const current = yield* currentDependenciesEffects(connection, row);
    for (const dep of record.dependencies)
      if (!current.some((item) => canonical(item) === canonical(dep)))
        fail('PROTECTED_SOURCE_UNBOUND');
    validateProtectedOutputProof(proof, yield* outputProtectionEffects(row), record.dependencies);
    if (request.kind === 'report') return Buffer.from(proof.reportBytes);
    if (request.kind === 'attachment') return Buffer.from(proof.attachmentBytes[attachmentIndex]);
    if (request.kind === 'metadata') return structuredClone(descriptor);
    if (request.kind === 'revision') return structuredClone(record);
    if (
      !Number.isSafeInteger(request.index) ||
      request.index < 0 ||
      request.index >= record.sources.length
    )
      fail('INVALID_PROTECTED_READ');
    return validateProtectedSourcePayload(record.sources[request.index]);
  }
  function* consumeProtectedSourceEffects(connection, row, source, resultRef) {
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
  function* revokeDocumentEffects(connection, input) {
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
  function protectedOutputList(output) {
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
          protectedDependenciesAsync(runId) {
            return withExistingPostgresRun(
              runId,
              (tx, row) => runSessionEffectsAsync(tx, currentDependenciesEffects(db, row)),
              true
            );
          },
          verifyProtectedQueryResultAsync(runId, call, value) {
            return withExistingPostgresRun(
              runId,
              (tx, row) =>
                runSessionEffectsAsync(tx, verifyProtectedQueryResultEffects(db, row, call, value)),
              true
            );
          },
          consumeProtectedSourceAsync(runId, source, resultRef) {
            return withExistingPostgresRun(
              runId,
              (tx, row) =>
                runSessionEffectsAsync(
                  tx,
                  consumeProtectedSourceEffects(db, row, source, resultRef)
                ),
              true
            );
          },
          protectedOutputAsync(runId) {
            return withExistingPostgresRun(
              runId,
              (tx, row) => runSessionEffectsAsync(tx, registeredOutputEffects(db, row)),
              true
            );
          },
          listProtectedOutputsAsync(runId) {
            return this.protectedOutputAsync(runId).then(protectedOutputList);
          },
          readProtectedOutputAsync(runId, request, proof) {
            return withExistingPostgresRun(
              runId,
              (tx, row) =>
                runSessionEffectsAsync(tx, readProtectedOutputEffects(db, row, request, proof)),
              true
            );
          }
        }
      : {};
  function* outputProtectionEffects(row) {
    const { authority } = yield* protectedScopeEffects(row);
    return protectedSessionArtifactScope(row, authority);
  }
  function registeredOutput(row) {
    return runSessionEffectsSync(db, registeredOutputEffects(db, row));
  }
  function* registeredOutputEffects(connection, row) {
    yield* currentDependenciesEffects(connection, row);
    return yield* storedOutputEffects(row);
  }
  function* storedOutputEffects(row) {
    const item = yield ['row', 'SELECT fact FROM protected_outputs WHERE run_id=$1', row.run_id];
    if (!item) return null;
    const { authority } = yield* protectedScopeEffects(row);
    return validateProtectedOutputFact(
      parsed(item.fact, PROTECTED_OUTPUT_BYTES),
      protectedSessionArtifactScope(row, authority)
    );
  }
  function* requiredReportEffects(connection, row) {
    const output = yield* registeredOutputEffects(connection, row);
    if (!output) fail('PROTECTED_REPORT_REQUIRED');
    const state = parsed(row.snapshot, MAX_CHECKPOINT_JSON),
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
  function publicationFacts(row) {
    publicationScope(row);
    return runSessionEffectsSync(db, publicationRowsEffects(db, row));
  }
  async function publicationFactsAsync(tx, row, state, metadata = db) {
    publicationScope(row, state);
    return runSessionEffectsAsync(tx, publicationRowsEffects(metadata, row));
  }
  function* publicationRowsEffects(metadata, row) {
    yield* currentDependenciesEffects(metadata, row);
    const versions = yield [
      'rows',
      'SELECT * FROM publication_versions WHERE run_id=$1 ORDER BY revision',
      row.run_id
    ];
    const slot = yield ['row', 'SELECT event FROM publication_events WHERE run_id=$1', row.run_id];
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
  function decodePublicationFacts(row, versions, slot, protectedOutput) {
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
        const binding = parsed(version.binding, 1024);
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
  function planPublication(row, prepared, expectedRevision, versions, protectedOutput) {
    const replacing = expectedRevision !== undefined;
    const current = versions.at(-1);
    if (replacing && !current) fail('PUBLICATION_NOT_FOUND');
    if (replacing && current.receipt.revision !== expectedRevision)
      fail('PUBLICATION_REVISION_MISMATCH');
    const binding = {
      definitionHash: digest(row.definition),
      hostHash: digest(canonical(parsed(row.snapshot, MAX_CHECKPOINT_JSON).host ?? null)),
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
    if (current?.receipt.revision >= 3) fail('PUBLICATION_MODIFICATION_LIMIT');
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
  function commitPublication(row, proposed, expectedRevision) {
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
  function matchPublication(identity, versions) {
    const value = versions.find((item) => item.receipt.revision === identity.revision);
    if (!value || canonical(value.receipt) !== canonical(identity))
      fail('PUBLICATION_IDENTITY_UNAVAILABLE');
    return structuredClone(value);
  }
  async function confirmPublicationAsync(receipt) {
    const identity = validatePublicationReceipt(receipt);
    if (closed) fail('SESSION_CLOSED');
    return await withExistingPostgresSession(
      postgres,
      { profileVersion: db.profileVersion },
      async (tx) => {
        if (closed) fail('SESSION_CLOSED');
        const [row] = (await tx.query('SELECT * FROM runs WHERE run_id=$1', [identity.runId])).rows;
        if (!row) fail('UNKNOWN_RUN');
        if (scheduled) await assertScheduledWorkRun(tx, row, scheduledWorkReference(row.run_id));
        const state = await asyncView(tx, row);
        return matchPublication(identity, await publicationFactsAsync(tx, row, state));
      }
    );
  }
  function cancelRoot(rootId) {
    cancelSessionRootSync(db, rootId, cancelledCheckpointBytes);
  }
  function* controlRunEffects(runId, options, kind) {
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
      state = yield ['view', row];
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
      active(row, (yield ['row', 'SELECT * FROM roots WHERE root_id=$1', row.root_id]) ?? null);
    if (
      digest(canonical(state.definition)) !== expectedDefinitionHash ||
      digest(canonical(state.snapshot)) !== expectedCheckpointHash
    )
      fail('CONTROL_STATE_CHANGED');
    if (kind === 'continuation-handoff') {
      const safe = (s) =>
        ['ready', 'proposal-sealed', 'result-committed', 'result-consumed'].includes(s.phase) &&
        s.gatewayOutcome !== 'unknown' &&
        !s.inFlight &&
        !s.unknownEffects?.length &&
        !s.partialEffects?.length;
      if (row.owner !== null && row.lease_until > now()) fail('CONTROL_LEASE_BUSY');
      if (!safe(state.snapshot)) fail('CONTINUATION_UNSAFE');
      for (const child of yield [
        'rows',
        'SELECT * FROM runs WHERE root_id=$1 AND run_id<>$2',
        runId,
        runId
      ]) {
        const c = yield ['view', child];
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
    const terminal = yield ['view', yield* getRunEffects(runId)],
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
  function controlRun(runId, options, kind) {
    return transaction(() => {
      const steps = controlRunEffects(runId, options, kind);
      let response;
      for (let step = steps.next(); ; step = steps.next(response)) {
        if (step.done) return step.value;
        const [effect, value, ...params] = step.value;
        response =
          effect === 'view'
            ? view(value)
            : effect === 'initialize'
              ? db.exec(value)
              : db[effect](value, ...params);
      }
    });
  }
  function controlRunAsync(runId, options, kind) {
    return withPostgresSessionOperation(false, async (tx) => {
      const steps = controlRunEffects(runId, options, kind);
      let response;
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
  function insertRun(input) {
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
  }) {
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
      for (const documentId of definition.config.allowedDocuments)
        yield* grantFromEffects(db, documentId);
    }
    if (yield ['row', 'SELECT 1 FROM runs WHERE run_id=$1', runId]) fail('RUN_EXISTS');
    if (parentRunId !== null && dynamicKnowledge) fail('KNOWLEDGE_QUERY_SCOPE');
    if (parentRunId !== null) {
      const parent = yield* getRunEffects(parentRunId);
      const root = active(
        parent,
        (yield ['row', 'SELECT * FROM roots WHERE root_id=$1', parent.root_id]) ?? null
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
      const siblings = yield [
        'rows',
        'SELECT definition FROM runs WHERE parent_run_id=$1',
        parentRunId
      ];
      if (
        siblings.some(
          (row) => parsed(row.definition, 65536).config.taskId === definition.config.taskId
        )
      )
        fail('CHILD_EXISTS');
      if (siblings.length >= 64) fail('CHILD_LIMIT');
      if (parent.parent_run_id !== null) fail('CHILD_DEPTH_LIMIT');
      if (rootId !== undefined && rootId !== parent.root_id) fail('ROOT_SCOPE_MISMATCH');
      rootId = parent.root_id;
      const previous = parsed(parent.definition, 65536);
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
      for (const key of ['allowedTools', 'allowedDocuments'])
        if (
          previous.config[key] &&
          (!definition.config[key] ||
            definition.config[key].some((value) => !previous.config[key].includes(value)))
        )
          fail('CHILD_SCOPE_MISMATCH');
      for (const kind of ['plugins', 'adapters'])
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
    yield* initializeKnowledgeQueryEffects(db, runId);
    return yield* getRunEffects(runId);
  }
  function boundSchedule(reference) {
    return runSessionEffectsSync(db, boundScheduleEffects(db, reference));
  }
  function* boundScheduleEffects(connection, reference) {
    if (!scheduled) fail('SCHEDULE_PROFILE_REQUIRED');
    validateScheduleReference(reference);
    const fact = yield* scheduleFactEffects(connection, reference.scheduleId);
    if (scheduleCanonical(fact.reference) !== scheduleCanonical(reference))
      fail('SCHEDULE_BINDING_MISMATCH');
    return fact;
  }
  // Only this Session handle can observe its own acknowledged materialization.
  // An ambiguous COMMIT or a cold read of a persisted occurrence grants no writer.
  const freshScheduleReferences = scheduled && postgres ? new Map() : null;
  const manualScheduleReferences = scheduled && postgres ? new Map() : null;
  const scheduledWorkReference = (runId) =>
    freshScheduleReferences.get(runId) ?? manualScheduleReferences.get(runId);
  async function assertScheduledWorkRun(tx, row, reference) {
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
      config.allowedTools.some(
        (tool) => !['read_page', 'read_result', 'save_report'].includes(tool)
      )
    )
      fail('SCHEDULE_BINDING_MISMATCH');
  }
  function* cancelScheduleEffects(connection, reference, revoke) {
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
    fact,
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
  async function scheduleViewAsync(tx, fact) {
    if (fact.materializedRunId === null) return scheduleView(fact, null);
    const row = await runSessionEffectsAsync(tx, getRunEffects(fact.materializedRunId));
    return scheduleView(fact, await asyncView(tx, row));
  }
  function applyScheduleSync(effects) {
    return transaction(() => {
      const { fact, extra } = runSessionEffectsSync(db, effects);
      return { ...scheduleView(fact), ...extra };
    });
  }
  function applyScheduleAsync(effects) {
    return withPostgresSessionOperation(false, async (tx) => {
      const { fact, extra } = await runSessionEffectsAsync(tx, effects);
      return { ...(await scheduleViewAsync(tx, fact)), ...extra };
    });
  }
  function prepareConfirmation({ schedule, definition, snapshot }) {
    if (!scheduled) fail('SCHEDULE_PROFILE_REQUIRED');
    encodeDefinition(definition);
    encodeCheckpoint(snapshot);
    validateRuntimeCheckpoint(snapshot, definition);
    const prepared = prepareSchedule(schedule, definition, snapshot);
    return { schedule, encoded: json(prepared.envelope, 131072), reference: prepared.reference };
  }
  function* confirmScheduleEffects({ schedule, encoded, reference }) {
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
  }) {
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
  function validateChildOperationInput(parentClaim, input) {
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
  function* commitChildOperationEffects(parentClaim, input, parent, child, p, c, install) {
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
  function validateChildCancellation(parent, child) {
    if (
      parent.parent_run_id !== null ||
      parent.root_id !== parent.run_id ||
      child.parent_run_id !== parent.run_id ||
      child.root_id !== parent.root_id
    )
      fail('CHILD_CANCEL_SCOPE_MISMATCH');
  }
  function validateChildReadClaim(token) {
    if (
      !object(token) ||
      !identifier(token.runId) ||
      !identifier(token.owner) ||
      !Number.isSafeInteger(token.fence) ||
      token.fence < 1
    )
      fail('INVALID_CLAIM');
  }
  function validateDeliveryClaim(token) {
    if (
      !object(token) ||
      !identifier(token.runId) ||
      !identifier(token.owner) ||
      !Number.isSafeInteger(token.fence) ||
      token.fence < 1
    )
      fail('INVALID_CLAIM');
  }
  function applyAsyncKnowledgeQuery(token, effect) {
    validateDeliveryClaim(token);
    return withClaimedPostgresWriter(token.runId, token.owner, token.fence, true, (tx, row) =>
      runSessionEffectsAsync(tx, effect(row))
    );
  }
  const store = {
    ...(postgres ? { checkpointAccess: 'postgres-async@1' } : {}),
    dispatchKnowledgeQuery: (token, callId, stage) =>
      knowledgeQueries.dispatch(token, callId, stage),
    completeKnowledgeQuery: (token, callId, encoded) =>
      knowledgeQueries.complete(token, callId, encoded),
    knowledgeQueryEffect(runId, callId) {
      return transaction(() => knowledgeQueries.read(runId, callId));
    },
    knowledgeQueryBudget(runId) {
      return transaction(() => knowledgeQueries.budget(runId));
    },
    ...(postgres && dynamicKnowledge
      ? {
          inspectKnowledgeQueriesAsync(runId) {
            return withExistingPostgresRun(
              runId,
              async (tx, row) => ({
                run: await asyncView(tx, row),
                budget: await runSessionEffectsAsync(tx, readKnowledgeQueryBudgetEffects(db, runId))
              }),
              true
            );
          },
          knowledgeQueryEffectAsync(runId, callId) {
            return withPostgresSessionOperation(true, (tx) =>
              runSessionEffectsAsync(tx, readKnowledgeQueryReceiptEffects(db, runId, callId))
            );
          },
          ...(readOnly
            ? {}
            : {
                dispatchKnowledgeQueryAsync(token, callId, stage) {
                  return applyAsyncKnowledgeQuery(token, (row) =>
                    dispatchKnowledgeQueryEffects(db, row, callId, stage)
                  );
                },
                completeKnowledgeQueryAsync(token, callId, encoded) {
                  return applyAsyncKnowledgeQuery(token, (row) =>
                    completeKnowledgeQueryEffects(db, row, callId, encoded)
                  );
                }
              })
        }
      : {}),
    validateCheckpoint(snapshot) {
      encodeCheckpoint(snapshot);
      return true;
    },
    confirmSchedule(input) {
      return applyScheduleSync(confirmScheduleEffects(prepareConfirmation(input)));
    },
    inspectSchedule(reference) {
      return transaction(() => scheduleView(boundSchedule(reference)));
    },
    materializeSchedule(input) {
      return applyScheduleSync(materializeScheduleEffects(input));
    },
    ...(postgres && scheduled
      ? {
          confirmScheduleAsync(input) {
            return applyScheduleAsync(confirmScheduleEffects(prepareConfirmation(input)));
          },
          inspectScheduleAsync(reference) {
            return withPostgresSessionOperation(true, async (tx) =>
              scheduleViewAsync(
                tx,
                await runSessionEffectsAsync(tx, boundScheduleEffects(db, reference))
              )
            );
          },
          async materializeScheduleAsync(input) {
            const result = await applyScheduleAsync(materializeScheduleEffects(input));
            if (result.materializedNow === true)
              freshScheduleReferences.set(result.runId, structuredClone(result.reference));
            return result;
          },
          async selectManualScheduledWorkAsync(runId, reference) {
            if (readOnly) fail('SESSION_READ_ONLY');
            await withExistingPostgresRun(
              runId,
              async (tx, row) => {
                const fact = await runSessionEffectsAsync(tx, boundScheduleEffects(db, reference));
                if (fact.materializedRunId !== row.run_id) fail('SCHEDULE_BINDING_MISMATCH');
                if (row.status === 'active') await assertScheduledWorkRun(tx, row, reference);
              },
              true
            );
            manualScheduleReferences.set(runId, structuredClone(reference));
          }
        }
      : {}),
    cancelSchedule(reference, { revoke = false } = {}) {
      if (typeof revoke !== 'boolean') fail('INVALID_SCHEDULE');
      return transaction(() =>
        scheduleView(runSessionEffectsSync(db, cancelScheduleEffects(db, reference, revoke)))
      );
    },

    initializeDocumentLibrary(manifests) {
      return transaction(() =>
        runSessionEffectsSync(db, initializeDocumentLibraryEffects(db, manifests))
      );
    },
    protectedDependencies(runId) {
      return transaction(() => {
        if (!protectedProfile) fail('DOCUMENT_PROFILE_REQUIRED');
        return structuredClone(currentDependencies(getRun(runId)));
      });
    },
    verifyProtectedQueryResult(runId, call, value) {
      if (!protectedProfile) fail('DOCUMENT_PROFILE_REQUIRED');
      return transaction(() =>
        runSessionEffectsSync(db, verifyProtectedQueryResultEffects(db, getRun(runId), call, value))
      );
    },
    readProtectedOutput(runId, request, proof) {
      if (!protectedProfile) fail('DOCUMENT_PROFILE_REQUIRED');
      return transaction(() =>
        runSessionEffectsSync(db, readProtectedOutputEffects(db, getRun(runId), request, proof))
      );
    },
    listProtectedOutputs(runId) {
      return transaction(() => {
        if (!protectedProfile) fail('DOCUMENT_PROFILE_REQUIRED');
        return protectedOutputList(registeredOutput(getRun(runId)));
      });
    },
    protectedOutput(runId) {
      return transaction(() => {
        if (!protectedProfile) fail('DOCUMENT_PROFILE_REQUIRED');
        return registeredOutput(getRun(runId));
      });
    },
    consumeProtectedSource(runId, source, resultRef) {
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
    revokeDocument(input) {
      return transaction(() => runSessionEffectsSync(db, revokeDocumentEffects(db, input)));
    },

    ...protectedAsyncReads,
    ...(postgres !== undefined && protectedProfile && !readOnly
      ? {
          documentAuthorityAsync() {
            return withPostgresSessionOperation(true, (tx) =>
              runSessionEffectsAsync(tx, authorityFromEffects())
            );
          },
          initializeDocumentLibraryAsync(manifests) {
            return withPostgresSessionOperation(false, (tx) =>
              runSessionEffectsAsync(tx, initializeDocumentLibraryEffects(db, manifests))
            );
          },
          revokeDocumentAsync(input) {
            return withPostgresSessionOperation(false, (tx) =>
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
    create(input) {
      if (scheduled) fail('SCHEDULE_MATERIALIZATION_REQUIRED');
      return transaction(() => insertRun(input));
    },
    inspect(runId) {
      return observe(() => view(getRun(runId)));
    },
    ...(postgres
      ? {
          inspectAsync(runId) {
            return withExistingPostgresRun(runId, asyncView, true);
          },
          inspectWorkerCompletionAsync(runId, includePublication) {
            return withExistingPostgresRun(
              runId,
              async (tx, row) => {
                const run = await asyncView(tx, row);
                const values = includePublication ? await publicationFactsAsync(tx, row, run) : [];
                return { run, publication: values.at(-1)?.receipt ?? null };
              },
              true
            );
          },
          inspectAdmissionPairAsync(parentId, childId) {
            return withExistingPostgresRun(
              parentId,
              async (tx, row) => {
                const parent = await asyncView(tx, row);
                if (childId === parentId) return [parent, parent];
                const child = await runSessionEffectsAsync(tx, getRunEffects(childId));
                return [parent, await asyncView(tx, child)];
              },
              true
            );
          },
          createAsync(input) {
            if (scheduled) fail('SCHEDULE_MATERIALIZATION_REQUIRED');
            // A child shares its parent's Session turn through its COMMIT.
            return withPostgresDispatchSessionTurn(postgres, () =>
              withPostgresSessionOperation(false, async (tx) => {
                const row = await runSessionEffectsAsync(tx, insertRunEffects(input));
                return asyncView(tx, row);
              })
            );
          }
        }
      : {}),
    researchDeliveryParts(runId) {
      return observe(() => readResearchDeliveryParts(db, getRun(runId)));
    },
    ...(postgres && !scheduled && !protectedProfile && !dynamicKnowledge
      ? {
          readResearchDeliveryContextAsync(runId) {
            return withExistingPostgresRun(
              runId,
              async (tx, row) => ({
                run: await asyncView(tx, row),
                parts: await runSessionEffectsAsync(tx, readResearchDeliveryPartsEffects(db, row))
              }),
              true
            );
          },
          ...(!readOnly
            ? {
                commitResearchDeliveryPartAsync(token, call) {
                  validateDeliveryClaim(token);
                  return withClaimedPostgresWriter(
                    token.runId,
                    token.owner,
                    token.fence,
                    true,
                    (tx, row) =>
                      runSessionEffectsAsync(tx, appendResearchDeliveryPartEffects(db, row, call))
                  );
                }
              }
            : {})
        }
      : {}),
    commitResearchDeliveryPart(token, call) {
      return transaction(() => {
        validateDeliveryClaim(token);
        const row = writer(token.runId, token.owner, token.fence);
        return appendResearchDeliveryPart(db, row, call);
      });
    },
    readClaim(token) {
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
    response(runId, questionId) {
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
    responseHistory(runId) {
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
          responseHistoryAsync(runId) {
            return withExistingPostgresRun(
              runId,
              async (tx, row) => {
                const state = await asyncView(tx, row);
                return displayResponseHistory(
                  await runSessionEffectsAsync(tx, responseHistoryEffects(row, state)),
                  state
                );
              },
              true
            );
          },
          confirmResponseAsync(runId, call, result) {
            return withExistingPostgresRun(
              runId,
              async (tx, row) => {
                const state = await asyncView(tx, row);
                const facts = await runSessionEffectsAsync(tx, responseHistoryEffects(row, state));
                return confirmResponseFact(facts, call, result);
              },
              true
            );
          }
        }
      : {}),
    responseStatus(runId) {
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
    receiveResponse(input) {
      validateResponseInput(input);
      return transaction(() => {
        const existing = runSessionEffectsSync(db, responseReuseEffects(input));
        const row = getRun(input.runId);
        return runSessionEffectsSync(db, receiveResponseEffects(row, view(row), input, existing));
      });
    },
    confirmResponse(runId, call, result) {
      return transaction(() => {
        const row = getRun(runId);
        return confirmResponseFact(
          runSessionEffectsSync(db, responseHistoryEffects(row, view(row))),
          call,
          result
        );
      });
    },
    publication(runId, revision) {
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
    publicationRevisions(runId) {
      return observe(() => structuredClone(publicationFacts(getRun(runId))));
    },
    publicationEvent(runId) {
      return observe(() => {
        const value = publicationFacts(getRun(runId)).at(-1);
        return value ? committedPublicationEvent(value) : null;
      });
    },
    confirmPublication(receipt) {
      const identity = validatePublicationReceipt(receipt);
      return transaction(() =>
        matchPublication(identity, publicationFacts(getRun(identity.runId)))
      );
    },
    ...(postgres !== undefined && (!scheduled || !readOnly) ? { confirmPublicationAsync } : {}),
    ...(postgres
      ? {
          publicationRevisionsAsync(runId) {
            return withExistingPostgresRun(
              runId,
              async (tx, row) => publicationFactsAsync(tx, row, await asyncView(tx, row)),
              true
            );
          },
          async publicationAsync(runId, revision) {
            if (
              revision !== undefined &&
              (!Number.isSafeInteger(revision) || revision < 1 || revision > 3)
            )
              fail('INVALID_PUBLICATION_REVISION');
            const versions = await store.publicationRevisionsAsync(runId);
            return revision === undefined
              ? (versions.at(-1) ?? null)
              : (versions.find((v) => v.receipt.revision === revision) ?? null);
          },
          async publicationEventAsync(runId) {
            const latest = await store.publicationAsync(runId);
            return latest ? committedPublicationEvent(latest) : null;
          }
        }
      : {}),
    listChildren(parentRunId) {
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
    findChild(parentRunId, taskId) {
      if (!identifier(taskId)) fail('INVALID_TASK_ID');
      return transaction(() => {
        getRun(parentRunId);
        const children = db.rows('SELECT * FROM runs WHERE parent_run_id=$1', parentRunId);
        if (children.length > 64) fail('CHILD_LIMIT');
        const matches = children.filter(
          (row) => parsed(row.definition, 65536).config.taskId === taskId
        );
        if (matches.length > 1) fail('CORRUPT_CHILD_RELATION');
        return matches.length ? view(matches[0]) : null;
      });
    },
    childOperation(parentRunId, callId) {
      return transaction(() => {
        getRun(parentRunId);
        if (!childOperationCallId(callId)) fail('INVALID_CHILD_OPERATION_REQUEST');
        return childOperationFactFrom(db, parentRunId, callId);
      });
    },
    commitChildOperation(parentClaim, input) {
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
              if (!hasChildOperationTable(db)) db.exec(childOperationSchema);
            }
          )
        );
      });
    },
    ...(postgres && !scheduled && !protectedProfile && !dynamicKnowledge
      ? {
          listChildrenAsync(parentRunId) {
            return withExistingPostgresRun(
              parentRunId,
              async (tx) => {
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
          readChildParentContextAsync(parentRunId) {
            return withExistingPostgresRun(
              parentRunId,
              async (tx, parent) => {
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
          childOperationAsync(parentRunId, callId) {
            if (!childOperationCallId(callId)) fail('INVALID_CHILD_OPERATION_REQUEST');
            return withExistingPostgresRun(
              parentRunId,
              (tx) =>
                runSessionEffectsAsync(tx, childOperationFactFromEffects(db, parentRunId, callId)),
              true
            );
          },
          ...(!readOnly
            ? {
                readChildParentClaimAsync(token) {
                  validateChildReadClaim(token);
                  return withClaimedPostgresWriter(
                    token.runId,
                    token.owner,
                    token.fence,
                    true,
                    asyncView
                  );
                },
                commitChildOperationAsync(parentClaim, input) {
                  validateChildOperationInput(parentClaim, input);
                  return withClaimedPostgresWriter(
                    parentClaim.runId,
                    parentClaim.owner,
                    parentClaim.fence,
                    true,
                    async (tx, parent) => {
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
                cancelChildAsync(parentRunId, childRunId, token) {
                  if (token !== undefined) {
                    validateChildReadClaim(token);
                    if (token.runId !== parentRunId) fail('CHILD_CANCEL_SCOPE_MISMATCH');
                  }
                  return withExistingPostgresRun(parentRunId, async (tx, parent) => {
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
    controlFact(runId) {
      return transaction(() => {
        getRun(runId);
        return controlFactFrom(db, runId);
      });
    },
    ...(postgres
      ? {
          controlFactAsync(runId) {
            return withExistingPostgresRun(
              runId,
              (tx) => runSessionEffectsAsync(tx, controlFactFromEffects(db, runId)),
              true
            );
          },
          ...(!readOnly
            ? {
                revokeAsync: (runId, options) => controlRunAsync(runId, options, 'revoke'),
                prepareContinuationAsync: (runId, options) =>
                  controlRunAsync(runId, options, 'continuation-handoff')
              }
            : {})
        }
      : {}),
    revoke(runId, options) {
      return controlRun(runId, options, 'revoke');
    },
    prepareContinuation(runId, options) {
      return controlRun(runId, options, 'continuation-handoff');
    },
    // Explicit operator control of one direct Child. Root cancellation remains separate.
    // Fence revocation and unknown-dispatch retention use the original Session owner.
    cancelChild(parentRunId, childRunId) {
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
    cancel(runId) {
      return transaction(() =>
        view(cancelSessionRunSync(db, runId, cancelledCheckpointBytes, identifier))
      );
    },
    ...(postgres && !scheduled && !readOnly
      ? {
          cancelAsync(runId) {
            return withPostgresSessionOperation(false, async (tx) =>
              asyncView(
                tx,
                await cancelSessionRunAsync(tx, runId, cancelledCheckpointBytes, identifier)
              )
            );
          }
        }
      : {}),
    claim(runId, owner) {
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
          claimAsync(runId, owner) {
            return claimPostgresRun(runId, owner);
          },
          ...(scheduled
            ? {
                async claimFreshScheduleAsync(runId, owner) {
                  const reference = freshScheduleReferences.get(runId);
                  if (!reference) fail('SCHEDULE_FRESH_WORKER_REQUIRED');
                  return claimPostgresRun(runId, owner, { reference, fresh: true });
                },
                async claimScheduledWorkAsync(runId, owner) {
                  const reference = manualScheduleReferences.get(runId);
                  return reference
                    ? claimPostgresRun(runId, owner, { reference, fresh: false })
                    : store.claimFreshScheduleAsync(runId, owner);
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
  async function claimPostgresRun(runId, owner, scheduleWork) {
    if (!identifier(owner)) fail('INVALID_OWNER');
    const reference = scheduleWork?.reference;
    const initial = await withExistingPostgresRun(runId, async (tx, row) => {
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
    make(runId, owner, initial, scheduleReference) {
      const { rootId, fence } = initial;
      // A witness binds the exact first INSERT attempt to the original claim.
      // It is never a receipt on its own. The native path may retain it after
      // a COMMIT with unknown outcome, then prove it in a fresh snapshot.
      let initialPublicationAck;
      function publicationWitness(row, prepared, result, readView, native = false) {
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
      function confirmPublicationWitness(witness, prepared, values) {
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
      function terminalFinishCandidate(expected) {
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
      function matchesTerminalFinish(row, state, expected) {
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
      function terminalFinishProof(saved, expected) {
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
      const requireUnmeteredDispatch = (row, { definition, snapshot: prior }, snapshot) => {
        const call = prior.proposal?.calls?.[prior.cursor],
          effect = snapshot.inFlight;
        if (
          row.parent_run_id !== null ||
          (definition.config.researchControl !== RESEARCH_CONTROL &&
            definition.config.dailyBriefBudget !== DAILY_BRIEF_BUDGET) ||
          !requirePolicy('./research-budget-policy.mts').omitsToolDebit(
            true,
            call?.name,
            effect?.name
          ) ||
          !definition.config.allowedTools.includes(call.name) ||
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
      const requireReservationBudget = (root, kind, snapshot, readDefinition) => {
        const preserveMain =
          kind === 'model' &&
          snapshot?.purpose === 'compaction' &&
          readDefinition().config.workingInput?.compaction?.version ===
            'gateway-history-compaction@3';
        if (root[kind + '_used'] + (preserveMain ? 1 : 0) >= root[kind + '_limit'])
          fail('ROOT_BUDGET_EXHAUSTED');
      };
      function* assertProtectedReservationEffects(row, kind, snapshot) {
        if (protectedProfile) {
          const dependencies = yield* currentDependenciesEffects(db, row);
          if (kind === 'tool') {
            const persisted = parsed(row.snapshot, MAX_CHECKPOINT_JSON),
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
              const grant = yield* grantFromEffects(db, call.arguments?.documentId);
              if (!definition.config.allowedDocuments.includes(grant.document_id))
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
      const reserve = (kind, snapshot) => {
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
            const saved = parsed(getRun(runId).snapshot, MAX_CHECKPOINT_JSON),
              call = saved.proposal?.calls?.[saved.cursor];
            if (saved.phase === 'tool-dispatched' && call?.name === 'knowledge_query')
              knowledgeQueries.reserve({ runId, owner, fence }, call);
          }
          return view(getRun(runId));
        });
      };
      function validateProposalGroupRejection(row, snapshot) {
        const prior = parsed(row.snapshot, MAX_CHECKPOINT_JSON),
          calls = prior.proposal?.calls,
          sha = (v) => createHash('sha256').update(canonical(v)).digest('hex');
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
        const definition = parsed(row.definition, 65536);
        let shared;
        for (let i = 0; i < calls.length; i++) {
          const call = calls[i],
            m = snapshot.messages[prior.messages.length + i],
            r = m?.result,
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
      function* askResponseEffects(row, initial, expected) {
        const state = originalResponseState(initial, expected, 'proposal-sealed');
        const history = yield* responseHistoryEffects(row, state);
        const previous = history.at(-1);
        if (
          interaction
            ? history.length >= state.definition.config.interaction.maxQuestions ||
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
        const root = yield ['row', 'SELECT * FROM roots WHERE root_id=$1', rootId];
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
      function* adoptResponseEffects(row, initial, expected) {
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
      function* queryProtectedPagesEffects(row, state, callId, query, documents) {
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
        const old = yield [
          'row',
          'SELECT * FROM protected_query_facts WHERE run_id=$1 AND call_id=$2',
          runId,
          callId
        ];
        if (old) {
          const fact = yield* queryFactFromEffects(db, old, true);
          if (fact.querySha256 !== querySha256) fail('PROTECTED_QUERY_MISMATCH');
          return queryValue(fact);
        }
        const allowedDocuments = [];
        for (const id of definition.config.allowedDocuments)
          if ((yield* grantFromEffects(db, id)).status === 'allowed') allowedDocuments.push(id);
        const candidates = allowedDocuments.length
          ? searchPages({ query, documents, allowedDocuments, limit: 2 })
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
          (yield ['row', 'SELECT COUNT(*) AS n FROM protected_query_facts WHERE run_id=$1', runId])
            .n >= definition.limits.maxTools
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
      function* registerProtectedOutputEffects(row, state, proof) {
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
      function* bindProtectedSourceEffects(row, source, resultRef) {
        const { authority, definition } = yield* protectedScopeEffects(row);
        const grant = yield* grantFromEffects(db, source?.documentId);
        if (!definition.config.allowedDocuments.includes(grant.document_id))
          fail('PROTECTED_SCOPE_MISMATCH');
        if (grant.status !== 'allowed') fail('DOCUMENT_REVOKED');
        const fact = bindProtectedSource({
          authority,
          manifest: grant.manifest,
          source,
          resultRef
        });
        const old = yield [
          'row',
          'SELECT fact FROM protected_dependencies WHERE run_id=$1 AND result_ref=$2',
          runId,
          resultRef
        ];
        if (old) {
          if (canonical(parsed(old.fact, 4096)) !== canonical(fact))
            fail('PROTECTED_BINDING_MISMATCH');
          return structuredClone(fact);
        }
        if (
          (yield ['row', 'SELECT COUNT(*) AS n FROM protected_dependencies WHERE run_id=$1', runId])
            .n >= 4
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
      async function commitPostgresPublication(proposed, expectedRevision) {
        initialPublicationAck = undefined;
        let candidate;
        try {
          const committed = await withClaimedPostgresWriter(
            runId,
            owner,
            fence,
            true,
            async (tx, row) => {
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
          if (error?.code === 'POSTGRES_ACK_UNKNOWN' && candidate)
            initialPublicationAck = candidate;
          throw error;
        }
      }
      return Object.freeze({
        dispatchKnowledgeQuery: (callId, stage) =>
          knowledgeQueries.dispatch({ runId, owner, fence }, callId, stage),
        completeKnowledgeQuery: (callId, encoded) =>
          knowledgeQueries.complete({ runId, owner, fence }, callId, encoded),
        queryProtectedPages(callId, query, documents) {
          if (!protectedProfile) fail('DOCUMENT_PROFILE_REQUIRED');
          return transaction(() => {
            const row = writer(runId, owner, fence);
            return runSessionEffectsSync(
              db,
              queryProtectedPagesEffects(row, view(row).snapshot, callId, query, documents)
            );
          });
        },
        registerProtectedOutput(proof) {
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
        rejectProposalGroup(snapshot) {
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
                    queryProtectedPagesAsync(callId, query, documents) {
                      return withClaimedPostgresWriter(runId, owner, fence, true, async (tx, row) =>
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
                    registerProtectedOutputAsync(proof) {
                      return withClaimedPostgresWriter(runId, owner, fence, true, async (tx, row) =>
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
                    bindProtectedSourceAsync(source, resultRef) {
                      return withClaimedPostgresWriter(runId, owner, fence, true, async (tx, row) =>
                        runSessionEffectsAsync(
                          tx,
                          bindProtectedSourceEffects(row, source, resultRef)
                        )
                      );
                    },
                    async reserveAsync(kind, snapshot) {
                      if (!['model', 'tool'].includes(kind)) fail('INVALID_BUDGET_KIND');
                      const encoded =
                        snapshot === undefined ? undefined : encodeCheckpoint(snapshot);
                      return withClaimedPostgresWriter(
                        runId,
                        owner,
                        fence,
                        true,
                        async (tx, row, root) => {
                          await runSessionEffectsAsync(
                            tx,
                            assertProtectedReservationEffects(row, kind, snapshot)
                          );
                          requireReservationBudget(root, kind, snapshot, () =>
                            parsed(row.definition, 65536)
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
                    async dispatchUnmeteredToolAsync(snapshot) {
                      const encoded = encodeCheckpoint(snapshot);
                      return withClaimedPostgresWriter(
                        runId,
                        owner,
                        fence,
                        true,
                        async (tx, row) => {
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
                    async reserveAsync(kind, snapshot) {
                      if (!['model', 'tool'].includes(kind)) fail('INVALID_BUDGET_KIND');
                      const encoded =
                        snapshot === undefined ? undefined : encodeCheckpoint(snapshot);
                      return await withClaimedPostgresWriter(
                        runId,
                        owner,
                        fence,
                        true,
                        async (tx, row, root) => {
                          requireReservationBudget(root, kind, snapshot, () =>
                            parsed(row.definition, 65536)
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
                            const saved = parsed(row.snapshot, MAX_CHECKPOINT_JSON),
                              call = saved.proposal?.calls?.[saved.cursor];
                            if (
                              saved.phase === 'tool-dispatched' &&
                              call?.name === 'knowledge_query'
                            )
                              await runSessionEffectsAsync(
                                tx,
                                reserveKnowledgeQueryEffects(db, row, call)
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
                    askResponseAsync(expected) {
                      return withClaimedPostgresWriter(
                        runId,
                        owner,
                        fence,
                        true,
                        async (tx, row) => {
                          const state = await asyncView(tx, row);
                          const saved = await runSessionEffectsAsync(
                            tx,
                            askResponseEffects(row, state, expected)
                          );
                          return asyncView(tx, saved);
                        }
                      );
                    },
                    adoptResponseAsync(expected) {
                      return withClaimedPostgresWriter(
                        runId,
                        owner,
                        fence,
                        true,
                        async (tx, row) => {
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
              rejectProposalGroupAsync(snapshot) {
                const encoded = encodeCheckpoint(snapshot);
                return withClaimedPostgresWriter(runId, owner, fence, true, async (tx, row) => {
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
                return await withClaimedPostgresWriter(runId, owner, fence, false, async (tx) => {
                  const until = now() + leaseMs;
                  await tx.query('UPDATE runs SET lease_until=$1 WHERE run_id=$2', [until, runId]);
                  return until;
                });
              },
              async releaseAsync() {
                return await withExistingPostgresRun(runId, async (tx, row) => {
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
              async finishAsync(snapshot) {
                const encoded = encodeCheckpoint(snapshot, true);
                return await withClaimedPostgresWriter(
                  runId,
                  owner,
                  fence,
                  false,
                  async (tx, row) => {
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
              async checkpointAsync(snapshot) {
                const encoded = encodeCheckpoint(snapshot);
                return await withClaimedPostgresWriter(
                  runId,
                  owner,
                  fence,
                  true,
                  async (tx, row) => {
                    const prior = parsed(row.snapshot, MAX_CHECKPOINT_JSON);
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
        checkpoint(snapshot) {
          const encoded = encodeCheckpoint(snapshot);
          return transaction(() => {
            const row = writer(runId, owner, fence);
            validateCheckpointTransition(row, snapshot, () => view(row));
            db.change('UPDATE runs SET snapshot=$1 WHERE run_id=$2', encoded, runId);
            return view(getRun(runId));
          });
        },
        askResponse(expected) {
          return transaction(() => {
            if (!ordinary) fail('ORDINARY_PROFILE_REQUIRED');
            const row = writer(runId, owner, fence);
            const saved = runSessionEffectsSync(db, askResponseEffects(row, view(row), expected));
            return view(saved);
          });
        },
        adoptResponse(expected) {
          return transaction(() => {
            const row = writer(runId, owner, fence);
            const saved = runSessionEffectsSync(db, adoptResponseEffects(row, view(row), expected));
            return saved ? view(saved) : null;
          });
        },
        bindProtectedSource(source, resultRef) {
          return transaction(() => {
            const row = writer(runId, owner, fence);
            return runSessionEffectsSync(db, bindProtectedSourceEffects(row, source, resultRef));
          });
        },
        reserve,
        dispatchUnmeteredTool(snapshot) {
          const encoded = encodeCheckpoint(snapshot);
          return transaction(() => {
            const row = writer(runId, owner, fence),
              { definition, snapshot: prior } = view(row);
            requireUnmeteredDispatch(row, { definition, snapshot: prior }, snapshot);
            db.change('UPDATE runs SET snapshot=$1 WHERE run_id=$2', encoded, runId);
            return view(getRun(runId));
          });
        },
        publish(prepared) {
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
        confirmInitialPublication(prepared) {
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
              async publishAsync(proposed) {
                return commitPostgresPublication(proposed);
              },
              async replacePublicationAsync(proposed, expectedRevision) {
                if (
                  !Number.isSafeInteger(expectedRevision) ||
                  expectedRevision < 1 ||
                  expectedRevision > 3
                )
                  fail('INVALID_PUBLICATION_REVISION');
                return commitPostgresPublication(proposed, expectedRevision);
              },
              async confirmInitialPublicationAsync(prepared) {
                const witness = initialPublicationAck;
                if (!witness || canonical(validatePublication(prepared)) !== witness.prepared)
                  return null;
                return await withExistingPostgresRun(
                  runId,
                  async (tx, row) => {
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
        replacePublication(prepared, expectedRevision) {
          if (expectedRevision === undefined) fail('INVALID_PUBLICATION_REVISION');
          return transaction(() =>
            commitPublication(writer(runId, owner, fence), prepared, expectedRevision)
          );
        },
        finish(snapshot) {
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
        confirmTerminalFinish(expected) {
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
              async confirmTerminalFinishAsync(expected) {
                if (!terminalFinishCandidate(expected)) return null;
                // This is a fresh, read-only snapshot after the old transaction
                // has closed. Do not acquire the writer lock or replay a finish.
                return await withExistingPostgresRun(
                  runId,
                  async (tx, row) => {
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
          claim: (kind) => {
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
              publication: store.publication,
              publicationRevisions: store.publicationRevisions,
              publicationEvent: store.publicationEvent,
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
        async (tx, tables) => {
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
        (tx, { state, tables }) => op(tx, state, tables)
      );
    });
  const activeChildrenSql =
    "SELECT 1 FROM runs WHERE root_id=$1 AND run_id<>$2 AND (status='active' OR owner IS NOT NULL OR lease_until<>0)";
  const unsettledRootSql =
    "SELECT 1 FROM runs WHERE root_id=$1 AND (status='active' OR owner IS NOT NULL OR lease_until<>0)";
  function checkActiveAdmissionProof(ticket, current, expired, hasUnsettledChildren) {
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
  function checkTerminalAdmissionProof(ticket, current, root, hasUnsettledChildren) {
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
        async (tx, tables) => {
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
        (tx, { proof, tables }) => operation(tx, proof, tables)
      );
    });
  return bindPostgresSession(Object.freeze(store), postgres);
}

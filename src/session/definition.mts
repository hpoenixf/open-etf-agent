import {
  RESEARCH_CONTROL,
  DAILY_BRIEF_BUDGET,
  INPUT_CHART_PROMPT_REVISION
} from '../runtime/product-contract.mts';
import { isResearchToolMenu } from '../tools/research-tool-menu.mts';
import { isReasoningEffort } from '../providers/chat.mts';
import { validResearchProfile } from '../tools/research-intent.mts';
import { validateKnowledgeQueryConfig } from '../knowledge/query-session.mts';
import { validateInteractionDefinition } from '../human/interaction.mts';
import { validateControlObservations } from '../runtime/run-control.mts';
import { DOCUMENT_REVOCATION_PROFILE } from '../artifacts/source.mts';
import {
  hasOwnerClarification,
  hasResponseComposition,
  validateResponseProfile
} from '../human/response.mts';
import { validateTaskTime } from '../runtime/temporal.mts';
import { validateSessionCheckpoint } from './checkpoint-profile.mts';
import { fields, fail, identifier, hash, json, MAX_CHECKPOINT_JSON } from './codec.mts';
import type { RunRow, RootRow } from './row-view.mts';

type Binding = { id: string; version: string; schemaVersion?: string; contentSha256?: string };
export interface Bindings {
  gateway: { mode: string; provider: string; protocol: string; model: string; version: string };
  plugins: Binding[];
  adapters: Binding[];
}
interface Compaction {
  thresholdBytes: number;
  version: string;
  summaryTimeoutMs?: number;
  maxSummaryRounds?: number;
  encodedMaxBytes?: number | null;
}
export interface SessionConfig {
  directResponses?: boolean;
  chartPromptRevision?: string;
  researchControl?: string;
  dailyBriefBudget?: string;
  toolMenu?: unknown;
  knowledgeQueryEffects?: unknown;
  researchProfile?: string;
  reasoningEffort?: string;
  requireReport?: boolean;
  reportDelivery?: string;
  hostProjection?: string;
  allowedTools?: string[];
  allowedDocuments?: string[];
  documentCatalog?: { schemaVersion: string; id: string; sha256: string };
  pdfSnapshot?: {
    schemaVersion: string;
    parser: string;
    parserWorkerSha256: string;
    originalSha256: string;
    originalBytes: number;
    snapshotSha256: string;
  };
  contextBytes?: number;
  contextWorkingSetBytes?: number;
  taskId?: string | null;
  workingInput?: { memoryLibraryId?: string; compaction?: Compaction };
  publication?: string;
  taskTime?: unknown;
  ordinaryResponse?: unknown;
  interaction?: { schemaVersion: 'human-interaction@1'; maxQuestions: number };
  documentProtection?: { authorityId: string; libraryId: string };
}
export interface Definition {
  question: string;
  grantId: string;
  bindings: Bindings;
  limits: { maxRounds: number; maxTools: number; timeoutMs: number };
  rootLimits: { model: number; tool: number };
  deadlineAt: number;
  config: SessionConfig;
}
export interface RunRoot extends RootRow {
  readonly grant_id: string;
  readonly model_limit: number;
  readonly tool_limit: number;
  readonly deadline_at: number;
}

function validateBindings(value: Bindings) {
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
  for (const kind of ['plugins', 'adapters'] as const) {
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
  value: SessionConfig,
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
        value.allowedTools!.includes(name)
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
      !identifier(value.documentProtection!.authorityId) ||
      !identifier(value.documentProtection!.libraryId) ||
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
  for (const key of ['allowedTools', 'allowedDocuments'] as const)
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
            c.maxSummaryRounds! < 1 ||
            c.maxSummaryRounds! > 24
          : c.maxSummaryRounds !== undefined
      )
        fail('INVALID_DEFINITION');
      if (
        c.version === 'gateway-history-compaction@3'
          ? c.encodedMaxBytes !== null &&
            (!Number.isSafeInteger(c.encodedMaxBytes) ||
              c.encodedMaxBytes! < 1 ||
              c.encodedMaxBytes! > 1048576)
          : c.encodedMaxBytes !== undefined
      )
        fail('INVALID_DEFINITION');
    }
  }
}
export function definitionBytes(
  value: Definition,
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
export function checkpointBytes(
  value: unknown,
  terminal = false,
  ordinary = false,
  interaction = false
) {
  validateSessionCheckpoint(value, { terminal, ordinary, interaction });
  return json(value, MAX_CHECKPOINT_JSON);
}
export function validateRunRoot(
  row: RunRow,
  root: RunRoot | undefined,
  definition: Definition,
  snapshot: { phase: string; status?: string }
) {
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
export function hasProtectedSemantics(input: unknown): boolean {
  const value = input as { id?: unknown; version?: unknown; schemaVersion?: unknown };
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
    ].includes(value.schemaVersion as string)
  )
    return true;
  return Object.values(value).some(hasProtectedSemantics);
}

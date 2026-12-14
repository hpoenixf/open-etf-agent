import { runSessionEffectsSync } from '../session/row-effects.mts';
import { sha256 } from '../artifacts/source.mts';
import type {
  Database,
  Metadata,
  Statements,
  Claim,
  Transaction,
  Call,
  Checkpoint,
  KnowledgeBudget
} from '../session/contracts.mts';
import type { Definition } from '../session/definition.mts';
import type { RunRow } from '../session/row-view.mts';
import { canonical, fail, hash as hex, object } from '../session/codec.mts';

export interface QueryProfile {
  schemaVersion: 'local-knowledge-query@1';
  model: string;
  manifestSha256: string;
  catalogSha256: string;
  sourceManifestSha256: string;
  pageEvidenceSha256: string;
  dimensions: number;
  maxTokens: number;
  maxQueries: number;
}
export type QueryCall = {
  id: string;
  name: string;
  arguments: {
    query: string;
    limit?: number;
    documentIds?: readonly string[];
    documentMode?: 'prefer' | 'only';
  };
};
export type Encoding = {
  kind: 'query';
  id: string;
  inputSha256: string;
  tokenIdsSha256: string;
  tokenCount: number;
  vector: readonly number[];
};
interface Recorded {
  schemaVersion: 'knowledge-query-effect@1';
  runId: string;
  call: Call;
  fence: number;
  toolOrdinal: number;
  profileSha256: string;
  requestSha256: string;
  status: 'reserved' | 'completed';
  dispatchedPhysicalOperations: number;
  encoded: unknown;
  encodedSha256: string | null;
}
type Reserved = Recorded & { status: 'reserved'; encoded: null; encodedSha256: null };
export type Completed = Recorded & {
  status: 'completed';
  dispatchedPhysicalOperations: 2;
  encoded: Encoding;
  encodedSha256: string;
  call: QueryCall;
};
export type QueryEffect = Reserved | Completed;
type Scope = { row: RunRow; definition: Definition; config: QueryProfile };
type Usage = { reserved: number };
type CallKey = { call_id: string };
type RunKey = { run_id: string };
type Active = Scope & { call: Call; toolOrdinal: number };
type Context = {
  db: Database;
  transaction: Transaction;
  writer: (runId: string, owner: string, fence: number) => RunRow;
};
const hash = (v: unknown): string => sha256(canonical(v));
const exact = (v: unknown, keys: readonly string[]): v is Record<string, unknown> =>
  object(v) && Object.keys(v).sort().join(',') === [...keys].sort().join(',');
export const knowledgeQuerySchemas = [
  'CREATE TABLE knowledge_query_usage (run_id TEXT PRIMARY KEY REFERENCES runs(run_id), reserved INTEGER NOT NULL CHECK(reserved>=0)) STRICT',
  'CREATE TABLE knowledge_query_effects (run_id TEXT NOT NULL REFERENCES runs(run_id), call_id TEXT NOT NULL, tool_ordinal INTEGER NOT NULL, fact TEXT NOT NULL, PRIMARY KEY(run_id,call_id), UNIQUE(run_id,tool_ordinal)) STRICT'
];
export function hasKnowledgeQueryTables(db: Database) {
  return runSessionEffectsSync(db, hasKnowledgeQueryTablesEffects(db));
}
function* hasKnowledgeQueryTablesEffects(db: Metadata): Statements<boolean> {
  if (db.dialect === 'postgres') return db.profileVersion === 7;
  const n = (
    (yield [
      'row',
      "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name IN ('knowledge_query_usage','knowledge_query_effects')"
    ]) as { n: number }
  ).n;
  if (n !== 0 && n !== 2) fail('KNOWLEDGE_QUERY_RECORD_CHANGED');
  return n === 2;
}
export function* initializeKnowledgeQueryEffects(db: Database, runId: string): Statements<void> {
  if (!(yield* scopeEffects(db, runId))) return;
  if (!(yield* hasKnowledgeQueryTablesEffects(db))) {
    if (db.dialect === 'postgres' || !db.exec) fail('KNOWLEDGE_QUERY_SCOPE');
    for (const sql of knowledgeQuerySchemas) db.exec(sql);
  }
  yield ['change', 'INSERT INTO knowledge_query_usage VALUES($1,0)', runId];
}

export function validateKnowledgeQueryConfig(v: unknown): QueryProfile {
  if (
    !exact(v, [
      'schemaVersion',
      'model',
      'manifestSha256',
      'catalogSha256',
      'sourceManifestSha256',
      'pageEvidenceSha256',
      'dimensions',
      'maxTokens',
      'maxQueries'
    ]) ||
    v.schemaVersion !== 'local-knowledge-query@1' ||
    typeof v.model !== 'string' ||
    !/^[-A-Za-z0-9._/]{1,128}$/.test(v.model) ||
    !['manifestSha256', 'catalogSha256', 'sourceManifestSha256', 'pageEvidenceSha256'].every((k) =>
      hex(v[k])
    ) ||
    typeof v.dimensions !== 'number' ||
    !Number.isSafeInteger(v.dimensions) ||
    v.dimensions < 1 ||
    v.dimensions > 1024 ||
    typeof v.maxTokens !== 'number' ||
    !Number.isSafeInteger(v.maxTokens) ||
    v.maxTokens < 1 ||
    v.maxTokens > 1048576 ||
    typeof v.maxQueries !== 'number' ||
    !Number.isSafeInteger(v.maxQueries) ||
    v.maxQueries < 1 ||
    v.maxQueries > 16
  )
    fail('KNOWLEDGE_QUERY_CONFIG');
  return v as QueryProfile & Record<string, unknown>;
}
function* scopeEffects(_db: Metadata, runId: string): Statements<Scope | null> {
  const row = (yield ['row', 'SELECT * FROM runs WHERE run_id=$1', runId]) as
    (RunRow & Record<string, unknown>) | undefined;
  if (!row) fail('UNKNOWN_RUN');
  const definition: Definition = JSON.parse(row.definition);
  if (!definition.config.knowledgeQueryEffects) return null;
  const config = validateKnowledgeQueryConfig(definition.config.knowledgeQueryEffects);
  const binding = definition.bindings.adapters.find((b) => b.id === 'knowledge-query-effect');
  if (
    definition.bindings.plugins.length ||
    definition.bindings.adapters.some(
      (b) => !['knowledge-query-effect', 'publication'].includes(b.id)
    ) ||
    definition.config.allowedTools?.some(
      (n) => !['knowledge_query', 'read_page', 'read_result', 'save_report'].includes(n)
    ) ||
    definition.config.documentCatalog?.sha256 !== config.catalogSha256 ||
    (
      ['workingInput', 'ordinaryResponse', 'documentProtection', 'pdfSnapshot', 'taskTime'] as const
    ).some((k) => definition.config[k] !== undefined)
  )
    fail('KNOWLEDGE_QUERY_SCOPE');
  if (
    row.parent_run_id !== null ||
    row.root_id !== runId ||
    canonical(binding) !==
      canonical({
        id: 'knowledge-query-effect',
        version: config.schemaVersion,
        contentSha256: hash(config)
      }) ||
    !definition.config.allowedTools?.includes('knowledge_query')
  )
    fail('KNOWLEDGE_QUERY_SCOPE');
  return { row, definition, config };
}
function currentCall(row: RunRow) {
  const s: Checkpoint = JSON.parse(row.snapshot);
  return s.phase === 'tool-dispatched' ? s.proposal?.calls?.[s.cursor] : null;
}
function validateEncoded(
  encoded: unknown,
  call: Call,
  config: QueryProfile
): asserts encoded is Encoding {
  if (typeof call.arguments.query !== 'string') fail('KNOWLEDGE_QUERY_RECEIPT');
  const input = { kind: 'query', id: sha256(call.arguments.query), text: call.arguments.query };
  if (
    !exact(encoded, ['kind', 'id', 'inputSha256', 'tokenIdsSha256', 'tokenCount', 'vector']) ||
    encoded.kind !== 'query' ||
    encoded.id !== input.id ||
    encoded.inputSha256 !== sha256(JSON.stringify(input)) ||
    !hex(encoded.tokenIdsSha256) ||
    typeof encoded.tokenCount !== 'number' ||
    !Number.isSafeInteger(encoded.tokenCount) ||
    encoded.tokenCount < 1 ||
    encoded.tokenCount > config.maxTokens ||
    !Array.isArray(encoded.vector) ||
    encoded.vector.length !== config.dimensions ||
    Array.from(encoded.vector).some(
      (n) => typeof n !== 'number' || !Number.isFinite(n) || Math.abs(n) > 1e10
    ) ||
    !encoded.vector.some((n) => n !== 0)
  )
    fail('KNOWLEDGE_QUERY_RECEIPT');
}
export function* readKnowledgeQueryReceiptEffects(
  db: Metadata,
  runId: string,
  callId: string
): Statements<QueryEffect | null> {
  const s = yield* scopeEffects(db, runId);
  if (!s) return null;
  if (!(yield* hasKnowledgeQueryTablesEffects(db))) fail('KNOWLEDGE_QUERY_RECORD_CHANGED');
  const item = (yield [
    'row',
    'SELECT fact,tool_ordinal FROM knowledge_query_effects WHERE run_id=$1 AND call_id=$2',
    runId,
    callId
  ]) as { fact: string; tool_ordinal: number } | undefined;
  if (!item) return null;
  let f: Recorded;
  try {
    f = JSON.parse(item.fact);
  } catch {
    fail('KNOWLEDGE_QUERY_RECORD_CHANGED');
  }
  if (
    !exact(f, [
      'schemaVersion',
      'runId',
      'call',
      'fence',
      'toolOrdinal',
      'profileSha256',
      'requestSha256',
      'status',
      'dispatchedPhysicalOperations',
      'encoded',
      'encodedSha256'
    ]) ||
    f.schemaVersion !== 'knowledge-query-effect@1' ||
    f.runId !== runId ||
    f.call?.id !== callId ||
    f.call?.name !== 'knowledge_query' ||
    !Number.isSafeInteger(f.fence) ||
    f.fence < 1 ||
    !Number.isSafeInteger(f.toolOrdinal) ||
    f.toolOrdinal < 1 ||
    f.toolOrdinal !== item.tool_ordinal ||
    f.toolOrdinal >
      (
        (yield ['row', 'SELECT tool_used FROM roots WHERE root_id=$1', runId]) as {
          tool_used: number;
        }
      ).tool_used ||
    f.profileSha256 !== hash(s.config) ||
    f.requestSha256 !== hash({ runId, call: f.call, profileSha256: f.profileSha256 }) ||
    !['reserved', 'completed'].includes(f.status) ||
    !Number.isSafeInteger(f.dispatchedPhysicalOperations) ||
    f.dispatchedPhysicalOperations < 0 ||
    f.dispatchedPhysicalOperations > 2 ||
    (f.status === 'completed'
      ? f.dispatchedPhysicalOperations !== 2 || !f.encoded
      : f.encoded !== null || f.encodedSha256 !== null)
  )
    fail('KNOWLEDGE_QUERY_RECORD_CHANGED');
  const snapshot: Checkpoint = JSON.parse(s.row.snapshot),
    calls = [
      ...(snapshot.messages ?? []).flatMap((m) => m.calls ?? []),
      ...(snapshot.proposal?.calls ?? [])
    ];
  if (!calls.some((c) => canonical(c) === canonical(f.call)))
    fail('KNOWLEDGE_QUERY_RECORD_CHANGED');
  if (f.status === 'completed' && f.encodedSha256 !== hash(f.encoded))
    fail('KNOWLEDGE_QUERY_RECORD_CHANGED');
  if (f.status === 'completed') validateEncoded(f.encoded, f.call, s.config);
  return structuredClone(f) as QueryEffect;
}
export function validateKnowledgeQueryDatabase(db: Database) {
  return runSessionEffectsSync(db, validateKnowledgeQueryDatabaseEffects(db));
}
export function* validateKnowledgeQueryDatabaseEffects(db: Metadata): Statements<void> {
  const present = yield* hasKnowledgeQueryTablesEffects(db),
    version = db.profileVersion;
  if (present && version !== 7) fail('KNOWLEDGE_QUERY_RECORD_CHANGED');
  for (const row of (yield ['scan', 'SELECT run_id,definition FROM runs']) as Iterable<RunKey>) {
    const s = yield* scopeEffects(db, row.run_id);
    if (!s) {
      if (version === 7) fail('KNOWLEDGE_QUERY_SCOPE');
      continue;
    }
    if (!present) fail('KNOWLEDGE_QUERY_RECORD_CHANGED');
    const usage = (yield [
        'row',
        'SELECT reserved FROM knowledge_query_usage WHERE run_id=$1',
        row.run_id
      ]) as Usage | undefined,
      effects = (yield [
        'rows',
        'SELECT call_id FROM knowledge_query_effects WHERE run_id=$1',
        row.run_id
      ]) as CallKey[];
    if (!usage || usage.reserved !== effects.length || usage.reserved > s.config.maxQueries)
      fail('KNOWLEDGE_QUERY_RECORD_CHANGED');
    for (const e of effects) yield* readKnowledgeQueryReceiptEffects(db, row.run_id, e.call_id);
  }
  if (present)
    for (const row of (yield [
      'scan',
      'SELECT run_id FROM knowledge_query_usage UNION SELECT run_id FROM knowledge_query_effects'
    ]) as Iterable<RunKey>)
      if (!(yield* scopeEffects(db, row.run_id))) fail('KNOWLEDGE_QUERY_RECORD_CHANGED');
}
// The caller supplies the row checked by the fenced writer. For reserve it
// must also have installed the checkpoint and tool debit in this transaction.
function* activeEffects(db: Metadata, row: RunRow, callId: string): Statements<Active> {
  const s = yield* scopeEffects(db, row.run_id),
    call = currentCall(row),
    snapshot: Checkpoint = JSON.parse(row.snapshot),
    toolOrdinal = (
      (yield ['row', 'SELECT tool_used FROM roots WHERE root_id=$1', row.root_id]) as {
        tool_used: number;
      }
    ).tool_used;
  if (
    !s ||
    call?.id !== callId ||
    call.name !== 'knowledge_query' ||
    canonical(snapshot.inFlight?.effective) !== canonical(call) ||
    toolOrdinal < 1
  )
    fail('KNOWLEDGE_QUERY_DISPATCH_REQUIRED');
  return { ...s, call, toolOrdinal };
}

export function* readKnowledgeQueryBudgetEffects(
  db: Metadata,
  runId: string
): Statements<KnowledgeBudget | null> {
  const s = yield* scopeEffects(db, runId);
  if (!s) return null;
  yield* validateKnowledgeQueryDatabaseEffects(db);
  const usage = (yield [
      'row',
      'SELECT reserved FROM knowledge_query_usage WHERE run_id=$1',
      runId
    ]) as Usage,
    effects = (yield [
      'rows',
      'SELECT call_id FROM knowledge_query_effects WHERE run_id=$1',
      runId
    ]) as CallKey[];
  let completed = 0,
    dispatchedPhysicalOperations = 0;
  for (const { call_id } of effects) {
    const f = yield* readKnowledgeQueryReceiptEffects(db, runId, call_id);
    if (!f) fail('KNOWLEDGE_QUERY_RECORD_CHANGED');
    if (f.status === 'completed') completed++;
    dispatchedPhysicalOperations += f.dispatchedPhysicalOperations;
  }
  return {
    maxQueries: s.config.maxQueries,
    reservedQueries: usage.reserved,
    reservedPhysicalOperations: 2 * usage.reserved,
    dispatchedPhysicalOperations,
    completedQueries: completed,
    unsettledQueries: usage.reserved - completed
  };
}

export function* reserveKnowledgeQueryEffects(
  db: Metadata,
  row: RunRow,
  call: Call
): Statements<Reserved> {
  const runId = row.run_id,
    s = yield* activeEffects(db, row, call?.id);
  if (canonical(call) !== canonical(s.call)) fail('KNOWLEDGE_QUERY_SCOPE');
  yield* validateKnowledgeQueryDatabaseEffects(db);
  if (yield* readKnowledgeQueryReceiptEffects(db, runId, call.id))
    fail('KNOWLEDGE_QUERY_ALREADY_CLAIMED');
  const usage = (yield [
    'row',
    'SELECT reserved FROM knowledge_query_usage WHERE run_id=$1',
    runId
  ]) as Usage;
  if (usage.reserved >= s.config.maxQueries) fail('KNOWLEDGE_QUERY_BUDGET_EXHAUSTED');
  if (
    yield [
      'row',
      'SELECT 1 FROM knowledge_query_effects WHERE run_id=$1 AND tool_ordinal=$2',
      runId,
      s.toolOrdinal
    ]
  )
    fail('KNOWLEDGE_QUERY_DISPATCH_REQUIRED');
  const profileSha256 = hash(s.config),
    f: Reserved = {
      schemaVersion: 'knowledge-query-effect@1',
      runId,
      call: structuredClone(call),
      fence: row.fence,
      toolOrdinal: s.toolOrdinal,
      profileSha256,
      requestSha256: hash({ runId, call, profileSha256 }),
      status: 'reserved',
      dispatchedPhysicalOperations: 0,
      encoded: null,
      encodedSha256: null
    };
  yield ['change', 'UPDATE knowledge_query_usage SET reserved=reserved+1 WHERE run_id=$1', runId];
  yield [
    'change',
    'INSERT INTO knowledge_query_effects VALUES($1,$2,$3,$4)',
    runId,
    call.id,
    s.toolOrdinal,
    canonical(f)
  ];
  return f;
}

function* updateEffect(f: QueryEffect): Statements<void> {
  yield [
    'change',
    'UPDATE knowledge_query_effects SET fact=$1 WHERE run_id=$2 AND call_id=$3',
    canonical(f),
    f.runId,
    f.call.id
  ];
}

export function* dispatchKnowledgeQueryEffects(
  db: Metadata,
  row: RunRow,
  callId: string,
  stage: string
): Statements<Reserved> {
  yield* activeEffects(db, row, callId);
  const f = yield* readKnowledgeQueryReceiptEffects(db, row.run_id, callId),
    expected = stage === 'tokenize' ? 0 : stage === 'encode' ? 1 : -1;
  if (f && f.fence !== row.fence) fail('KNOWLEDGE_QUERY_OUTCOME_UNKNOWN');
  if (!f || f.status !== 'reserved' || f.dispatchedPhysicalOperations !== expected)
    fail('KNOWLEDGE_QUERY_STAGE');
  f.dispatchedPhysicalOperations++;
  yield* updateEffect(f);
  return f;
}

export function* completeKnowledgeQueryEffects(
  db: Metadata,
  row: RunRow,
  callId: string,
  encoded: unknown
): Statements<Completed> {
  const s = yield* activeEffects(db, row, callId),
    f = yield* readKnowledgeQueryReceiptEffects(db, row.run_id, callId);
  if (f && f.fence !== row.fence) fail('KNOWLEDGE_QUERY_OUTCOME_UNKNOWN');
  if (!f || f.status !== 'reserved' || f.dispatchedPhysicalOperations !== 2)
    fail('KNOWLEDGE_QUERY_STAGE');
  validateEncoded(encoded, f.call, s.config);
  const completed: Completed = {
    ...f,
    call: f.call as Call & QueryCall,
    status: 'completed',
    dispatchedPhysicalOperations: 2,
    encoded: structuredClone(encoded),
    encodedSha256: hash(encoded)
  };
  yield* updateEffect(completed);
  return completed;
}

export function createSessionKnowledgeQueries({ db, transaction, writer }: Context) {
  const apply = <T,>(effects: Statements<T>) => runSessionEffectsSync(db, effects),
    active = ({ runId, owner, fence }: Claim) => writer(runId, owner, fence);
  return {
    read: (runId: string, callId: string) =>
      apply(readKnowledgeQueryReceiptEffects(db, runId, callId)),
    budget: (runId: string) => apply(readKnowledgeQueryBudgetEffects(db, runId)),
    reserve: (token: Claim, call: Call) =>
      apply(reserveKnowledgeQueryEffects(db, active(token), call)),
    dispatch: (token: Claim, callId: string, stage: string) =>
      transaction(() => apply(dispatchKnowledgeQueryEffects(db, active(token), callId, stage))),
    complete: (token: Claim, callId: string, encoded: unknown) =>
      transaction(() => apply(completeKnowledgeQueryEffects(db, active(token), callId, encoded)))
  };
}

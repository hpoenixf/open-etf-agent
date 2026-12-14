import { runSessionEffectsSync } from '../session/row-effects.mts';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { validateSource } from '../artifacts/source.mts';
import { validateSourceDescriptor } from '../artifacts/result-store.mts';
import { webProvenanceSha256 } from '../artifacts/web-source.mts';
import {
  RESEARCH_DELIVERY_LIMITS,
  validDeliveryId as id,
  exactDeliveryFields as exact,
  validateDeliveryArguments
} from './delivery-contract.mts';

import type { readSessionRowViewSync } from '../session/row-view.mts';
import type { RuntimeToolCall } from '../runtime/proposal.mts';

type RunRow = Parameters<typeof readSessionRowViewSync>[1];
type Metadata = { dialect: string; hasTable(name: string): boolean };
type LocalRows = Parameters<typeof runSessionEffectsSync>[0] &
  Metadata & { exec?(sql: string): unknown };
type Step = ReturnType<Parameters<typeof runSessionEffectsSync>[1]['next']>;
type Statement = Extract<Step, { done?: false }>['value'];
type Plan<T> = Generator<Statement, T, unknown>;
type StoredPart = { fact: string; part_id: string; call_id: string; ordinal: number };
type DeliveryRunRow = Pick<
  RunRow,
  'run_id' | 'root_id' | 'parent_run_id' | 'definition' | 'snapshot'
>;
type EvidenceFields = {
  kind?: string;
  resultRef?: string;
  sourceId?: string;
  documentId?: string;
  name?: string;
  version?: string;
  page?: number;
  sha256?: string;
  mediaType?: string;
  web?: unknown;
  pdf?: { cell?: unknown; tables?: unknown };
};
type HostResult = EvidenceFields & { webSha256?: string; pdfEvidenceSha256?: string };
// Tool output is not evidence just because it has a familiar shape.
// Only the consumed prefix, source registry and transport-specific checks below admit it.
type ResultValue = EvidenceFields & {
  sources?: EvidenceFields[];
  text?: string;
  textSha256?: string;
  url?: string;
  sourceRef?: string;
  manifestSha256?: string;
  schemaVersion?: string;
  status?: string;
  view?: { schemaVersion?: string; integrity?: string };
};
type Citation = { callId: string; ref: string; source: EvidenceFields };
type Message = {
  role: string;
  calls?: readonly RuntimeToolCall[];
  callId?: string;
  result?: {
    callId: string;
    status?: string;
    dispatched?: boolean;
    effective?: RuntimeToolCall;
    value?: unknown;
  };
};
type DeliveryDefinition = {
  bindings?: { adapters?: readonly unknown[] };
  config: { documentProtection?: unknown; allowedTools?: readonly string[]; publication?: string };
};
type DeliveryRun = {
  runId: string;
  rootId: string;
  parentRunId: string | null;
  definition: DeliveryDefinition;
  snapshot: {
    phase: string;
    cursor: number;
    messages: readonly Message[];
    host?: { results: readonly HostResult[] } | null;
    inFlight?: { callId: string; name: string; effective: RuntimeToolCall } | null;
    proposal?: { calls?: readonly RuntimeToolCall[] } | null;
  };
};
type Accepted = { call: RuntimeToolCall; value: ResultValue | null | undefined };
type Prepared = ReturnType<typeof prepareDeliveryPart>;
type Identity = {
  schemaVersion: 'research-delivery-part@1';
  runId: string;
  rootId: string;
  partId: string;
  ordinal: number;
  callHash: string;
  definitionHash: string;
  payloadHash: string;
  textHash: string;
  previousHash: string | null;
};
type Fact = Identity & { call: RuntimeToolCall; content: Prepared['content']; chainHash: string };
type Receipt = ReturnType<typeof receiptFor>;
type Delivered = { receipt: Receipt; content: Fact['content'] };
type Committed = Receipt & { idempotent: boolean };
type DeliveryToolOptions<Claim> = {
  runId: string;
  getClaim(): Claim;
  onDelivery?(event: { runId: string; receipt: unknown }): unknown;
  nativeSession?: boolean;
  store: {
    inspect(runId: string): DeliveryRun;
    researchDeliveryParts(runId: string): readonly Delivered[];
    readResearchDeliveryContextAsync?(
      runId: string
    ): Promise<{ run: DeliveryRun; parts: readonly unknown[] }>;
    commitResearchDeliveryPart(token: Claim, call: RuntimeToolCall): unknown;
    commitResearchDeliveryPartAsync?(token: Claim, call: RuntimeToolCall): Promise<unknown>;
  };
};
type ToolContext = { callId: string; signal?: AbortSignal };

export { RESEARCH_DELIVERY_LIMITS, validateDeliveryArguments };

// Delivery facts live in the original Session transaction. They do not own a
// worker, a queue, a model budget or a second task lifecycle.
export const RESEARCH_DELIVERY = 'ordered-research-delivery@1';
export const RESEARCH_DELIVERY_BINDING = Object.freeze({
  id: 'research-delivery',
  version: RESEARCH_DELIVERY
});
export const RESEARCH_DELIVERY_TOOL = 'send_answer_part';
export const RESEARCH_DELIVERY_SCHEMA =
  'CREATE TABLE research_delivery_parts (run_id TEXT NOT NULL REFERENCES runs(run_id), ordinal INTEGER NOT NULL, part_id TEXT NOT NULL, call_id TEXT NOT NULL, fact TEXT NOT NULL, PRIMARY KEY(run_id,ordinal), UNIQUE(run_id,part_id), UNIQUE(run_id,call_id)) STRICT';
function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
const object = (value: unknown) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
export const deliveryCanonical = (value: unknown) =>
  JSON.stringify(value, (_, item) =>
    object(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, item[key]])
        )
      : item
  );
export const deliverySha256 = (value: string | Uint8Array) =>
  createHash('sha256').update(value).digest('hex');
const hash = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const same = (a: unknown, b: unknown) => deliveryCanonical(a) === deliveryCanonical(b);

export function hasResearchDeliveryTable(db: Metadata) {
  return db.hasTable('research_delivery_parts');
}

export function hasResearchDelivery(definition: Pick<DeliveryDefinition, 'bindings'>) {
  return (
    definition?.bindings?.adapters?.some((binding) => same(binding, RESEARCH_DELIVERY_BINDING)) ===
    true
  );
}

// Only results consumed before this delivery call supply evidence. Later model
// text, a search hit and a matching number do not establish an original source.
function acceptedPrefix(run: DeliveryRun, call: RuntimeToolCall): Accepted[] {
  const messages = run.snapshot.messages;
  const occurrences = messages
    .flatMap((message) => (message.role === 'assistant' ? (message.calls ?? []) : []))
    .filter((item) => item.id === call.id);
  if (occurrences.length !== 1 || !same(occurrences[0], call)) fail('DELIVERY_CALL_UNBOUND');
  const resultAt = messages.findIndex(
    (message) => message.role === 'tool' && message.callId === call.id
  );
  const prefix = resultAt < 0 ? messages : messages.slice(0, resultAt);
  const calls = new Map<string, RuntimeToolCall>(),
    seen = new Set<string>(),
    result: Accepted[] = [];
  for (const message of prefix) {
    if (message.role === 'assistant')
      for (const candidate of message.calls ?? []) {
        if (calls.has(candidate.id)) fail('DELIVERY_HISTORY_CONFLICT');
        calls.set(candidate.id, candidate);
      }
    if (message.role !== 'tool') continue;
    const candidate = calls.get(message.callId!),
      receipt = message.result;
    if (!candidate || seen.has(message.callId!) || receipt?.callId !== candidate.id)
      fail('DELIVERY_HISTORY_CONFLICT');
    seen.add(message.callId!);
    if (
      receipt.status !== 'succeeded' ||
      receipt.dispatched !== true ||
      (receipt.effective && !same(receipt.effective, candidate))
    )
      continue;
    result.push({ call: candidate, value: receipt.value as Accepted['value'] });
  }
  return result;
}

function sourceCandidates(accepted: readonly Accepted[], registered: readonly HostResult[]) {
  const refs = new Map<string, Citation>();
  function add(ref: string, item: Citation) {
    if (!ref) return;
    const previous = refs.get(ref);
    if (previous && !same(previous.source, item.source)) fail('DELIVERY_SOURCE_CONFLICT');
    if (!previous) refs.set(ref, item);
  }
  for (const { call, value } of accepted) {
    for (const source of [value, ...(Array.isArray(value?.sources) ? value.sources : [])]) {
      if (!source?.sourceId || !source.resultRef) continue;
      try {
        validateSource(source);
      } catch {
        continue;
      }
      if (!/^result:sha256:[a-f0-9]{64}$/.test(source.resultRef)) continue;
      // A tool returning a Source-shaped object is not a source admission.
      // Reuse the original Host's acquired registry, including PDF/web identity.
      const admitted = registered.find(
        (item) => item.kind === 'source' && item.resultRef === source.resultRef
      );
      if (!admitted) continue;
      try {
        validateSourceDescriptor(admitted);
      } catch {
        fail('DELIVERY_SOURCE_REGISTRY_CHANGED');
      }
      if (
        (
          ['sourceId', 'documentId', 'name', 'version', 'page', 'sha256', 'mediaType'] as const
        ).some((key) => source[key] !== admitted[key]) ||
        (source.web ? webProvenanceSha256(source.web) : undefined) !== admitted.webSha256 ||
        (source.pdf?.cell || source.pdf?.tables
          ? deliverySha256(JSON.stringify(source.pdf))
          : undefined) !== admitted.pdfEvidenceSha256
      )
        continue;
      const item = { callId: call.id, ref: source.sourceId, source: structuredClone(source) };
      add(source.sourceId, item);
      add(source.resultRef, item);
    }
    if (
      !['public_web_read', 'public_web_continue', 'public_web_linked_pdf_page'].includes(
        call.name
      ) ||
      typeof value?.text !== 'string' ||
      !Number.isSafeInteger(value.page) ||
      value.page! < 1
    )
      continue;
    const pdf = call.name === 'public_web_linked_pdf_page';
    if (
      !(pdf
        ? ['web-pdf-original-page', 'web-pdf-original-cell@1'].includes(value.kind!)
        : ['public-web-page@1', 'public-web-page@2'].includes(value.kind!))
    )
      continue;
    if (deliverySha256(value.text) !== (pdf ? value.sha256 : value.textSha256)) continue;
    let url;
    try {
      url = new URL(value.url!);
    } catch {
      continue;
    }
    if (url.protocol !== 'https:' || url.username || url.password) continue;
    const ref = pdf ? 'PDF:' + value.sourceRef : 'WEB:' + value.manifestSha256 + ':' + value.page;
    if (
      !(pdf
        ? /^PDF:web-pdf-(page|cell):sha256:[a-f0-9]{64}$/.test(ref)
        : /^WEB:[a-f0-9]{64}:[1-9][0-9]{0,2}$/.test(ref))
    )
      continue;
    add(ref, { callId: call.id, ref, source: structuredClone(value) });
  }
  return refs;
}

function chartCandidate(item: Accepted) {
  const { call, value } = item;
  if (
    call.name === 'render_financial_chart' &&
    value?.schemaVersion === 'agent-financial-chart@1' &&
    value.status === 'saved' &&
    value.view?.schemaVersion === 'financial-chart-view@1' &&
    hash(value.view.integrity)
  )
    return { callId: call.id, value: structuredClone(value) };
  if (
    call.name === 'build_financial_chart' &&
    value?.schemaVersion === 'financial-chart@1' &&
    hash(value.sha256)
  )
    return { callId: call.id, value: structuredClone(value) };
  return null;
}

export function prepareDeliveryPart(run: DeliveryRun, call: RuntimeToolCall) {
  const args = validateDeliveryArguments(call?.arguments);
  if (
    call.name !== RESEARCH_DELIVERY_TOOL ||
    !id(call.id) ||
    run.parentRunId !== null ||
    run.rootId !== run.runId ||
    !hasResearchDelivery(run.definition) ||
    run.definition.config.documentProtection !== undefined ||
    !run.definition.config.allowedTools?.includes(RESEARCH_DELIVERY_TOOL) ||
    run.definition.config.publication !== 'publication@1'
  )
    fail('DELIVERY_SCOPE_MISMATCH');
  const accepted = acceptedPrefix(run, call),
    sources = sourceCandidates(accepted, run.snapshot.host?.results ?? []);
  const charts = new Map(
    accepted
      .map(chartCandidate)
      .filter((chart) => chart !== null)
      .map((chart) => [chart.callId, chart])
  );
  const citations = args.sourceRefs.map((ref) => {
    const value = sources.get(ref);
    if (!value) fail('DELIVERY_SOURCE_NOT_CONSUMED');
    return { ...structuredClone(value), ref };
  });
  const chartPayloads = args.chartCallIds.map((callId) => {
    const value = charts.get(callId);
    if (!value) fail('DELIVERY_CHART_NOT_CONSUMED');
    return structuredClone(value);
  });
  const content = { text: args.text, citations, charts: chartPayloads };
  const payload = deliveryCanonical(content);
  if (Buffer.byteLength(payload) > RESEARCH_DELIVERY_LIMITS.partBytes) fail('DELIVERY_PART_BOUND');
  return {
    partId: args.partId,
    call: structuredClone(call),
    content,
    payload,
    payloadHash: deliverySha256(payload),
    textHash: deliverySha256(args.text)
  };
}

function runFrom(row: DeliveryRunRow): DeliveryRun {
  return {
    runId: row.run_id,
    rootId: row.root_id,
    parentRunId: row.parent_run_id,
    definition: JSON.parse(row.definition),
    snapshot: JSON.parse(row.snapshot)
  };
}

function receiptFor(fact: Fact) {
  return {
    schemaVersion: 'research-delivery-receipt@1' as const,
    runId: fact.runId,
    rootId: fact.rootId,
    partId: fact.partId,
    callId: fact.call.id,
    ordinal: fact.ordinal,
    payloadHash: fact.payloadHash,
    textHash: fact.textHash,
    previousHash: fact.previousHash,
    chainHash: fact.chainHash
  };
}

function identityFor(fact: Identity) {
  return {
    schemaVersion: fact.schemaVersion,
    runId: fact.runId,
    rootId: fact.rootId,
    partId: fact.partId,
    ordinal: fact.ordinal,
    callHash: fact.callHash,
    definitionHash: fact.definitionHash,
    payloadHash: fact.payloadHash,
    textHash: fact.textHash,
    previousHash: fact.previousHash
  };
}

export function readResearchDeliveryParts(db: LocalRows, row: DeliveryRunRow) {
  return runSessionEffectsSync(db, readResearchDeliveryPartsEffects(db, row));
}
export function* readResearchDeliveryPartsEffects(
  db: Metadata,
  row: DeliveryRunRow
): Plan<Delivered[]> {
  if (!hasResearchDeliveryTable(db)) return [];
  const records = (yield [
    'rows',
    'SELECT * FROM research_delivery_parts WHERE run_id=$1 ORDER BY ordinal',
    row.run_id
  ]) as StoredPart[];
  if (records.length > RESEARCH_DELIVERY_LIMITS.parts) fail('DELIVERY_PART_BOUND');
  const run = runFrom(row);
  let previousHash: string | null = null,
    totalBytes = 0;
  return records.map((record, index) => {
    let fact: Fact;
    try {
      fact = JSON.parse(record.fact);
    } catch {
      fail('DELIVERY_INTEGRITY_FAILED');
    }
    if (
      !exact(fact, [
        'schemaVersion',
        'runId',
        'rootId',
        'partId',
        'ordinal',
        'call',
        'callHash',
        'definitionHash',
        'content',
        'payloadHash',
        'textHash',
        'previousHash',
        'chainHash'
      ]) ||
      fact.schemaVersion !== 'research-delivery-part@1' ||
      fact.runId !== row.run_id ||
      fact.rootId !== row.root_id ||
      fact.partId !== record.part_id ||
      fact.call?.id !== record.call_id ||
      fact.ordinal !== index + 1 ||
      fact.ordinal !== record.ordinal ||
      fact.previousHash !== previousHash ||
      fact.callHash !== deliverySha256(deliveryCanonical(fact.call)) ||
      fact.definitionHash !== deliverySha256(row.definition) ||
      fact.chainHash !== deliverySha256(deliveryCanonical(identityFor(fact)))
    )
      fail('DELIVERY_INTEGRITY_FAILED');
    const prepared = prepareDeliveryPart(run, fact.call);
    if (
      prepared.partId !== fact.partId ||
      prepared.payloadHash !== fact.payloadHash ||
      prepared.textHash !== fact.textHash ||
      !same(prepared.content, fact.content)
    )
      fail('DELIVERY_INTEGRITY_FAILED');
    totalBytes += Buffer.byteLength(prepared.payload);
    if (totalBytes > RESEARCH_DELIVERY_LIMITS.totalBytes) fail('DELIVERY_TOTAL_BOUND');
    previousHash = fact.chainHash;
    return { receipt: receiptFor(fact), content: structuredClone(fact.content) };
  });
}

// Either backend uses the same short statement plan after the original writer
// check. Only the existing local backend may lazily install its SQLite table.
export function appendResearchDeliveryPart(
  db: LocalRows,
  row: DeliveryRunRow,
  call: RuntimeToolCall
) {
  return runSessionEffectsSync(
    db,
    appendResearchDeliveryPartEffects(db, row, call, () => db.exec!(RESEARCH_DELIVERY_SCHEMA))
  );
}
export function* appendResearchDeliveryPartEffects(
  db: Metadata,
  row: DeliveryRunRow,
  call: RuntimeToolCall,
  installLocal?: () => unknown
): Plan<Committed> {
  const run = runFrom(row),
    state = run.snapshot;
  if (
    state.phase !== 'tool-dispatched' ||
    state.inFlight?.callId !== call.id ||
    state.inFlight?.name !== RESEARCH_DELIVERY_TOOL ||
    !same(state.inFlight.effective, call) ||
    !same(state.proposal?.calls?.[state.cursor], call)
  )
    fail('DELIVERY_DISPATCH_REQUIRED');
  const prepared = prepareDeliveryPart(run, call);
  if (!hasResearchDeliveryTable(db)) {
    if (db.dialect !== 'local' || !installLocal) fail('DELIVERY_SCHEMA_NOT_INSTALLED');
    installLocal();
  }
  const parts = yield* readResearchDeliveryPartsEffects(db, row);
  const existing = parts.find(
    (part) => part.receipt.callId === call.id || part.receipt.partId === prepared.partId
  );
  if (existing) {
    if (
      existing.receipt.callId !== call.id ||
      existing.receipt.partId !== prepared.partId ||
      existing.receipt.payloadHash !== prepared.payloadHash
    )
      fail('DELIVERY_PART_CONFLICT');
    return { ...existing.receipt, idempotent: true };
  }
  if (
    parts.length >= RESEARCH_DELIVERY_LIMITS.parts ||
    parts.reduce(
      (n, part) => n + Buffer.byteLength(deliveryCanonical(part.content)),
      Buffer.byteLength(prepared.payload)
    ) > RESEARCH_DELIVERY_LIMITS.totalBytes
  )
    fail('DELIVERY_TOTAL_BOUND');
  const unsigned: Omit<Fact, 'chainHash'> = {
    schemaVersion: 'research-delivery-part@1',
    runId: run.runId,
    rootId: run.rootId,
    partId: prepared.partId,
    ordinal: parts.length + 1,
    call: prepared.call,
    callHash: deliverySha256(deliveryCanonical(call)),
    definitionHash: deliverySha256(row.definition),
    content: prepared.content,
    payloadHash: prepared.payloadHash,
    textHash: prepared.textHash,
    previousHash: parts.at(-1)?.receipt.chainHash ?? null
  };
  const fact: Fact = {
    ...unsigned,
    chainHash: deliverySha256(deliveryCanonical(identityFor(unsigned)))
  };
  const inserted = yield [
    'change',
    'INSERT INTO research_delivery_parts(run_id,ordinal,part_id,call_id,fact) VALUES($1,$2,$3,$4,$5)',
    run.runId,
    fact.ordinal,
    fact.partId,
    call.id,
    deliveryCanonical(fact)
  ];
  if (inserted !== 1 && inserted !== 1n) fail('DELIVERY_INTEGRITY_FAILED');
  return { ...receiptFor(fact), idempotent: false };
}

export function validateResearchDeliveryDatabase(db: LocalRows) {
  return runSessionEffectsSync(db, validateResearchDeliveryDatabaseEffects(db));
}
export function* validateResearchDeliveryDatabaseEffects(db: Metadata): Plan<void> {
  if (!hasResearchDeliveryTable(db)) {
    if (db.dialect === 'postgres')
      for (const row of (yield ['scan', 'SELECT definition FROM runs']) as Iterable<
        Pick<RunRow, 'definition'>
      >) {
        if (hasResearchDelivery(JSON.parse(row.definition))) fail('DELIVERY_SCHEMA_NOT_INSTALLED');
      }
    return;
  }
  if (
    yield [
      'row',
      'SELECT 1 FROM research_delivery_parts p LEFT JOIN runs r ON r.run_id=p.run_id WHERE r.run_id IS NULL'
    ]
  )
    fail('DELIVERY_INTEGRITY_FAILED');
  for (const row of (yield [
    'scan',
    'SELECT * FROM runs WHERE run_id IN (SELECT DISTINCT run_id FROM research_delivery_parts)'
  ]) as Iterable<DeliveryRunRow>)
    yield* readResearchDeliveryPartsEffects(db, row);
}

export function createResearchDeliveryTool<Claim>({
  store,
  runId,
  getClaim,
  onDelivery,
  nativeSession
}: DeliveryToolOptions<Claim>) {
  if (
    nativeSession &&
    (typeof store.readResearchDeliveryContextAsync !== 'function' ||
      typeof store.commitResearchDeliveryPartAsync !== 'function')
  )
    fail('ASYNC_RESEARCH_DELIVERY_UNAVAILABLE');
  const existing = async (
    args: Partial<ReturnType<typeof validateDeliveryArguments>>,
    callId: string
  ) => {
    const { run, parts } = nativeSession
      ? await store.readResearchDeliveryContextAsync!(runId)
      : { run: store.inspect(runId), parts: undefined };
    const call = { id: callId, name: RESEARCH_DELIVERY_TOOL, arguments: args };
    const prepared = prepareDeliveryPart(run, call);
    const part = (
      (parts as readonly Delivered[] | undefined) ?? store.researchDeliveryParts(runId)
    ).find((value) => value.receipt.callId === callId);
    if (!part) return null;
    if (part.receipt.partId !== args.partId || part.receipt.payloadHash !== prepared.payloadHash)
      fail('DELIVERY_PART_CONFLICT');
    return part;
  };
  return {
    name: RESEARCH_DELIVERY_TOOL,
    recoveryVersion: RESEARCH_DELIVERY,
    description:
      'Persist one complete ordered answer section before showing it. Use a unique stable partId, exact text, already consumed original sourceRefs and already consumed chart tool call IDs. Sections are immutable; corrections are new sections. Do not include model reasoning or transport fragments. This does not finish the task; finish through the normal final answer.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['partId', 'text', 'sourceRefs', 'chartCallIds'],
      properties: {
        partId: { type: 'string', maxLength: 200 },
        text: { type: 'string', maxLength: RESEARCH_DELIVERY_LIMITS.textBytes },
        sourceRefs: {
          type: 'array',
          maxItems: RESEARCH_DELIVERY_LIMITS.citations,
          uniqueItems: true,
          items: { type: 'string' }
        },
        chartCallIds: {
          type: 'array',
          maxItems: RESEARCH_DELIVERY_LIMITS.charts,
          uniqueItems: true,
          items: { type: 'string' }
        }
      }
    },
    validate: validateDeliveryArguments,
    async execute(args: object, { callId, signal }: ToolContext) {
      signal?.throwIfAborted();
      const call = { id: callId, name: RESEARCH_DELIVERY_TOOL, arguments: args };
      const receipt = nativeSession
        ? await store.commitResearchDeliveryPartAsync!(getClaim(), call)
        : store.commitResearchDeliveryPart(getClaim(), call);
      // Notification is not proof of delivery. A consumer reads committed parts
      // by ordinal, including when its notification was lost during a crash.
      if (onDelivery)
        try {
          await onDelivery({ runId, receipt: structuredClone(receipt) });
        } catch {
          /* Readback remains authoritative. */
        }
      return receipt;
    },
    async reconcile(args: object, { callId }: ToolContext) {
      const part = await existing(args, callId);
      // A receipt proves this local effect. Never re-execute an absent receipt.
      return part ? { ...part.receipt, idempotent: false } : null;
    },
    async verifyResult(value: unknown, { call }: { call: RuntimeToolCall }) {
      const part = await existing(call.arguments, call.id);
      if (
        !part ||
        !exact(value, [...Object.keys(part.receipt), 'idempotent']) ||
        typeof value.idempotent !== 'boolean' ||
        !isDeepStrictEqual(
          Object.fromEntries(Object.keys(part.receipt).map((key) => [key, value[key]])),
          part.receipt
        )
      )
        fail('DELIVERY_RECEIPT_CHANGED');
    }
  };
}

export const RESEARCH_DELIVERY_GUIDANCE =
  '\n\nOrdered research delivery: as each useful section is ready, call send_answer_part with a stable unique partId. Include only original sourceRefs already read and chart call IDs already generated in this Run. Keep delivered text unchanged; publish any correction as a later section. Continue research from the accepted tool history after a safe restart. Finally save the required report and give the normal final answer. Do not claim uncommitted model stream fragments as delivered sections.';

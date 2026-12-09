import { runSessionEffectsSync } from './session-row-effects.mjs';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { validateSource } from './source.mjs';
import { validateSourceDescriptor } from './results.mjs';
import { webProvenanceSha256 } from './web-source.mjs';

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
export const RESEARCH_DELIVERY_LIMITS = Object.freeze({
  parts: 32,
  textBytes: 65536,
  partBytes: 786432,
  totalBytes: 8388608,
  citations: 8,
  charts: 4
});

const fail = (code) => {
  throw Object.assign(new Error(code), { code });
};
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
export const deliveryCanonical = (value) =>
  JSON.stringify(value, (_, item) =>
    object(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, item[key]])
        )
      : item
  );
export const deliverySha256 = (value) => createHash('sha256').update(value).digest('hex');
const hash = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const id = (value) =>
  typeof value === 'string' &&
  /^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,199}$/.test(value) &&
  !value.includes('://');
const exact = (value, names) =>
  object(value) && Object.keys(value).sort().join(',') === [...names].sort().join(',');
const same = (a, b) => deliveryCanonical(a) === deliveryCanonical(b);

export function hasResearchDeliveryTable(db) {
  return db.hasTable('research_delivery_parts');
}

export function hasResearchDelivery(definition) {
  return (
    definition?.bindings?.adapters?.some((binding) => same(binding, RESEARCH_DELIVERY_BINDING)) ===
    true
  );
}

export function validateDeliveryArguments(args) {
  if (
    !exact(args, ['partId', 'text', 'sourceRefs', 'chartCallIds']) ||
    !id(args.partId) ||
    typeof args.text !== 'string' ||
    !args.text.trim() ||
    !args.text.isWellFormed() ||
    args.text.includes('\0') ||
    Buffer.byteLength(args.text) > RESEARCH_DELIVERY_LIMITS.textBytes
  )
    fail('INVALID_DELIVERY_PART');
  for (const [key, maximum] of [
    ['sourceRefs', RESEARCH_DELIVERY_LIMITS.citations],
    ['chartCallIds', RESEARCH_DELIVERY_LIMITS.charts]
  ]) {
    if (
      !Array.isArray(args[key]) ||
      args[key].length > maximum ||
      new Set(args[key]).size !== args[key].length ||
      args[key].some(
        (value) =>
          typeof value !== 'string' ||
          !value ||
          Buffer.byteLength(value) > 300 ||
          /[\u0000-\u001f]/.test(value)
      )
    )
      fail('INVALID_DELIVERY_PART');
  }
  return structuredClone(args);
}

// Only results consumed before this delivery call supply evidence. Later model
// text, a search hit and a matching number do not establish an original source.
function acceptedPrefix(run, call) {
  const messages = run.snapshot.messages;
  const occurrences = messages
    .flatMap((message) => (message.role === 'assistant' ? (message.calls ?? []) : []))
    .filter((item) => item.id === call.id);
  if (occurrences.length !== 1 || !same(occurrences[0], call)) fail('DELIVERY_CALL_UNBOUND');
  const resultAt = messages.findIndex(
    (message) => message.role === 'tool' && message.callId === call.id
  );
  const prefix = resultAt < 0 ? messages : messages.slice(0, resultAt);
  const calls = new Map(),
    seen = new Set(),
    result = [];
  for (const message of prefix) {
    if (message.role === 'assistant')
      for (const candidate of message.calls ?? []) {
        if (calls.has(candidate.id)) fail('DELIVERY_HISTORY_CONFLICT');
        calls.set(candidate.id, candidate);
      }
    if (message.role !== 'tool') continue;
    const candidate = calls.get(message.callId),
      receipt = message.result;
    if (!candidate || seen.has(message.callId) || receipt?.callId !== candidate.id)
      fail('DELIVERY_HISTORY_CONFLICT');
    seen.add(message.callId);
    if (
      receipt.status !== 'succeeded' ||
      receipt.dispatched !== true ||
      (receipt.effective && !same(receipt.effective, candidate))
    )
      continue;
    result.push({ call: candidate, value: receipt.value });
  }
  return result;
}

function sourceCandidates(accepted, registered) {
  const refs = new Map();
  function add(ref, item) {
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
        ['sourceId', 'documentId', 'name', 'version', 'page', 'sha256', 'mediaType'].some(
          (key) => source[key] !== admitted[key]
        ) ||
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
      value.page < 1
    )
      continue;
    const pdf = call.name === 'public_web_linked_pdf_page';
    if (
      !(pdf
        ? ['web-pdf-original-page', 'web-pdf-original-cell@1'].includes(value.kind)
        : ['public-web-page@1', 'public-web-page@2'].includes(value.kind))
    )
      continue;
    if (deliverySha256(value.text) !== (pdf ? value.sha256 : value.textSha256)) continue;
    let url;
    try {
      url = new URL(value.url);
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

function chartCandidate(item) {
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

export function prepareDeliveryPart(run, call) {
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
      .filter(Boolean)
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

function runFrom(row) {
  return {
    runId: row.run_id,
    rootId: row.root_id,
    parentRunId: row.parent_run_id,
    definition: JSON.parse(row.definition),
    snapshot: JSON.parse(row.snapshot)
  };
}

function receiptFor(fact) {
  return {
    schemaVersion: 'research-delivery-receipt@1',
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

function identityFor(fact) {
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

export function readResearchDeliveryParts(db, row) {
  return runSessionEffectsSync(db, readResearchDeliveryPartsEffects(db, row));
}
function* readResearchDeliveryPartsEffects(db, row) {
  if (!hasResearchDeliveryTable(db)) return [];
  const records = yield [
    'rows',
    'SELECT * FROM research_delivery_parts WHERE run_id=$1 ORDER BY ordinal',
    row.run_id
  ];
  if (records.length > RESEARCH_DELIVERY_LIMITS.parts) fail('DELIVERY_PART_BOUND');
  const run = runFrom(row);
  let previousHash = null,
    totalBytes = 0;
  return records.map((record, index) => {
    let fact;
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

// Must be invoked inside Session's existing short synchronous transaction and
// only after its original active writer / fence check.
export function appendResearchDeliveryPart(db, row, call) {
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
    if (db.dialect !== 'local') fail('DELIVERY_SCHEMA_NOT_INSTALLED');
    db.exec(RESEARCH_DELIVERY_SCHEMA);
  }
  const parts = readResearchDeliveryParts(db, row);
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
  const fact = {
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
  fact.chainHash = deliverySha256(deliveryCanonical(identityFor(fact)));
  db.change(
    'INSERT INTO research_delivery_parts(run_id,ordinal,part_id,call_id,fact) VALUES($1,$2,$3,$4,$5)',
    run.runId,
    fact.ordinal,
    fact.partId,
    call.id,
    deliveryCanonical(fact)
  );
  return { ...receiptFor(fact), idempotent: false };
}

export function validateResearchDeliveryDatabase(db) {
  return runSessionEffectsSync(db, validateResearchDeliveryDatabaseEffects(db));
}
export function* validateResearchDeliveryDatabaseEffects(db) {
  if (!hasResearchDeliveryTable(db)) {
    if (db.dialect === 'postgres')
      for (const row of yield ['scan', 'SELECT definition FROM runs']) {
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
  for (const row of yield [
    'scan',
    'SELECT * FROM runs WHERE run_id IN (SELECT DISTINCT run_id FROM research_delivery_parts)'
  ])
    yield* readResearchDeliveryPartsEffects(db, row);
}

export function createResearchDeliveryTool({ store, runId, getClaim, onDelivery }) {
  const existing = (args, callId) => {
    const run = store.inspect(runId),
      call = { id: callId, name: RESEARCH_DELIVERY_TOOL, arguments: args };
    const prepared = prepareDeliveryPart(run, call);
    const part = store
      .researchDeliveryParts(runId)
      .find((value) => value.receipt.callId === callId);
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
    async execute(args, { callId, signal }) {
      signal?.throwIfAborted();
      const receipt = store.commitResearchDeliveryPart(getClaim(), {
        id: callId,
        name: RESEARCH_DELIVERY_TOOL,
        arguments: args
      });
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
    reconcile(args, { callId }) {
      const part = existing(args, callId);
      // A receipt proves this local effect. Never re-execute an absent receipt.
      return part ? { ...part.receipt, idempotent: false } : null;
    },
    verifyResult(value, { call }) {
      const part = existing(call.arguments, call.id);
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

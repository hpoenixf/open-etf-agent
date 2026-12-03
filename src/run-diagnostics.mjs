import {createHash} from 'node:crypto';

const fail = code => { throw Object.assign(new Error(code), {code}); };
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const boundedString = value => typeof value === 'string' && value.length > 0 && Buffer.byteLength(value) <= 4096;
const count = value => Number.isSafeInteger(value) && value >= 0 && value <= 1e12;
const duration = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 31 * 86400000;
const instant = value => Number.isSafeInteger(value) && value >= 0 && value <= 8640000000000000;
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const ref = (kind, value) => kind + ':' + hash([kind, value]);
const equal = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const statuses = new Set(['queued', 'running', 'waiting', 'completed', 'failed', 'cancelled', 'unknown', 'delivered', 'not-observed']);
export const DIAGNOSTIC_STAGES = Object.freeze(['queue', 'intent', 'evidence', 'model', 'tool', 'first-delivery', 'delivery', 'finalization', 'run']);
const phases = new Set(['ready', 'working-input', 'model-reserved', 'proposal-sealed', 'tool-dispatched', 'result-committed', 'result-consumed', 'awaiting-response', 'terminal']);
const nativeTypes = new Set(['run_started', 'run_resumed', 'run_yielded', 'model_proposal', 'summary_proposal', 'tool_proposal',
  'tool_result', 'file_saved', 'run_finished', 'worker_interrupted', 'working_note', 'compaction_pressure', 'context_fit',
  'validation_correction_offered', 'model_protocol_rejected', 'model_failover', 'filing_chart_composition_offered',
  'model_tool_menu', 'model_tool_menu_rejected', 'model_route_boundary', 'worker_cancel_requested', 'protected_final_degraded',
  'filing_answer_degraded', 'filing_chart_composition_filtered', 'filing_chart_composition_skipped']);
const intentTools = new Set(['select_research_intent', 'update_research_needs']);
const evidenceTools = new Set(['read_page', 'read_pdf_page', 'read_pdf_cell', 'knowledge_query', 'read_result',
  'public_web_search', 'public_web_search_deepseek', 'public_web_search_yuanbao', 'public_web_read', 'public_web_continue',
  'public_web_linked_pdf_page', 'wind_fund_daily_close']);
const otherTools = new Set(['calculate_change', 'create_csv', 'read_note', 'build_financial_chart', 'render_financial_chart',
  'read_research_skill', 'ask_response', 'save_report', 'send_answer_part']);
const knownCodes = new Set(['TIMEOUT', 'MODEL_OUTCOME_UNKNOWN', 'TOOL_OUTCOME_UNKNOWN', 'OUTCOME_UNKNOWN', 'MODEL_LIMIT',
  'TOOL_LIMIT', 'PROVIDER_PROTOCOL_INVALID', 'PROVIDER_FINISH_REJECTED', 'CANCELLED', 'LEASE_LOST', 'EXECUTION_FAILED',
  'LOG_WRITE_FAILED', 'LOG_CLOSE_FAILED', 'PUBLICATION_NOTIFICATION_UNCONFIRMED', 'WEB_URL_INVALID', 'ADMISSION_QUEUE_FULL']);
const choose = (table, key, fallback = 'unknown') => Object.hasOwn(table, key) ? table[key] : fallback;
const stateOf = status => choose({succeeded: 'completed', reused: 'completed', completed: 'completed', failed: 'failed', rejected: 'failed',
  cancelled: 'cancelled', unknown: 'unknown', interrupted: 'unknown', 'awaiting-response': 'waiting'}, status);
const toolLabel = name => intentTools.has(name) || evidenceTools.has(name) || otherTools.has(name) ? name : 'external-tool';
function toolStage(name) {
  if (intentTools.has(name)) return 'intent';
  if (evidenceTools.has(name)) return 'evidence';
  if (name === 'save_report') return 'finalization';
  if (name === 'send_answer_part') return 'delivery';
  return 'tool';
}
function errorProjection(code) {
  if (!boundedString(code)) return {code: null, codeRef: null};
  return {code: knownCodes.has(code) ? code : 'OTHER_FAILURE', codeRef: ref('code', code)};
}
function timeProjection(event) {
  return {atMs: instant(event.atMs) && boundedString(event.clockDomain) ? event.atMs : null,
    clockRef: instant(event.atMs) && boundedString(event.clockDomain) ? ref('clock', event.clockDomain) : null,
    durationMs: duration(event.durationMs) ? event.durationMs : null,
    durationBasis: duration(event.durationMs) ? 'recorded-span' : 'unknown'};
}

function projectEvent(event, {runId, rootId, fence, index}) {
  if (!record(event) || !nativeTypes.has(event.type) || event.runId !== runId || event.rootId !== rootId) return null;
  const type = event.type, sequence = count(event.sequence) && event.sequence > 0 ? event.sequence : null;
  const modelOrdinal = count(event.modelOrdinal) && event.modelOrdinal > 0 ? event.modelOrdinal : null;
  const callId = boundedString(event.callId) ? event.callId : null;
  const explicitId = boundedString(event.eventId) ? event.eventId : null;
  const identity = explicitId ? ['explicit', explicitId] : callId && ['tool_proposal', 'tool_result'].includes(type) ?
    ['tool', type, callId] : modelOrdinal ? ['model', type, modelOrdinal] : ['native', type, fence, sequence ?? index];
  const operationRef = callId ? ref('operation', [runId, 'tool', callId]) : modelOrdinal ?
    ref('operation', [runId, 'model', modelOrdinal]) : ref('operation', [runId, ...identity]);
  let stage = 'run', state = 'unknown', observation = type;
  if (['tool_proposal', 'tool_result'].includes(type)) {stage = toolStage(event.name); state = type === 'tool_proposal' ? 'running' : stateOf(event.status);}
  else if (['model_proposal', 'summary_proposal'].includes(type)) {stage = 'model'; state = 'completed';}
  else if (type === 'model_protocol_rejected' || type === 'model_tool_menu_rejected') {stage = 'model'; state = 'failed';}
  else if (type === 'model_route_boundary') {
    stage = 'model'; state = choose({'not-dispatched': 'unknown', 'provider-rejected': 'failed', 'settled-response': 'completed', 'outcome-unknown': 'unknown'}, event.modelBoundary);
  } else if (['model_tool_menu', 'model_failover', 'working_note', 'compaction_pressure', 'context_fit'].includes(type)) {stage = 'model'; state = 'running';}
  else if (type === 'file_saved') {stage = 'finalization'; state = 'completed'; observation = 'report-save-observed';}
  else if (type === 'run_finished') {stage = 'finalization'; state = event.status === 'completed' ? 'unknown' : stateOf(event.status); observation = 'pre-settlement-observation';}
  else if (type === 'run_started' || type === 'run_resumed') state = 'running';
  else if (type === 'run_yielded') state = 'waiting';
  else if (type === 'worker_cancel_requested') state = 'cancelled';
  const projected = {eventRef: ref('event', [runId, ...identity]), source: 'timeline', type, observation,
    stage, state, operationRef, tool: ['tool_proposal', 'tool_result'].includes(type) ? toolLabel(event.name) : null,
    toolRef: ['tool_proposal', 'tool_result'].includes(type) && boundedString(event.name) ? ref('tool', event.name) : null,
    sequence, fence, modelOrdinal, dispatched: typeof event.dispatched === 'boolean' ? event.dispatched : null,
    ...errorProjection(event.code), ...timeProjection(event)};
  if (['model_proposal', 'summary_proposal'].includes(type)) {
    projected.proposalKind = ['calls', 'final'].includes(event.kind) ? event.kind : 'unknown';
    projected.tokenUsage = {};
    for (const key of ['prompt_tokens', 'completion_tokens', 'total_tokens']) if (count(event.usage?.[key])) projected.tokenUsage[key] = event.usage[key];
  }
  return projected;
}

function checkpointProjection(checkpoint, runId, rootId) {
  if (!record(checkpoint) || checkpoint.runId !== runId || checkpoint.rootId !== rootId) return null;
  const snapshot = record(checkpoint.snapshot) ? checkpoint.snapshot : {};
  const status = ['active', 'completed', 'failed', 'cancelled'].includes(checkpoint.status) ? checkpoint.status : 'unknown';
  const phase = phases.has(snapshot.phase) ? snapshot.phase : 'unknown';
  const pendingExternalOutcome = snapshot.gatewayOutcome === 'unknown' ||
    Array.isArray(snapshot.unknownEffects) && snapshot.unknownEffects.length > 0 ||
    Array.isArray(snapshot.partialEffects) && snapshot.partialEffects.length > 0;
  const inFlightTool = boundedString(snapshot.inFlight?.name) ? snapshot.inFlight.name : null;
  return {status, phase, ownerActive: checkpoint.ownerActive === true, pendingExternalOutcome: Boolean(pendingExternalOutcome),
    modelOutcomeUnknown: snapshot.gatewayOutcome === 'unknown',
    inFlightStage: inFlightTool ? toolStage(inFlightTool) : null,
    inFlightTool: inFlightTool ? toolLabel(inFlightTool) : null,
    ...errorProjection(snapshot.code),
    modelAttempts: count(checkpoint.rootUsage?.model) ? checkpoint.rootUsage.model : null,
    toolAttempts: count(checkpoint.rootUsage?.tool) ? checkpoint.rootUsage.tool : null};
}

function admissionEvents(tickets, runId, rootId) {
  const events = [], seen = new Map();
  let duplicates = 0;
  if (!Array.isArray(tickets) || tickets.length > 1000) fail('DIAGNOSTIC_ADMISSION_LIMIT');
  for (const ticket of tickets) {
    if (!record(ticket) || ticket.runId !== runId || ticket.rootId !== rootId || !boundedString(ticket.ticketId) ||
        !['queued', 'admitted', 'dispatched', 'completed', 'cancelled', 'unknown'].includes(ticket.state)) continue;
    const modelOrdinal = count(ticket.modelOrdinal) && ticket.modelOrdinal > 0 ? ticket.modelOrdinal : null;
    const atMs = instant(ticket.updatedAt) ? ticket.updatedAt : null;
    const event = {eventRef: ref('event', [runId, 'admission', ticket.ticketId, ticket.state, atMs]), source: 'admission',
      type: 'admission_state', observation: ticket.state, stage: 'queue',
      state: ({queued: 'queued', admitted: 'completed', dispatched: 'completed', completed: 'completed', cancelled: 'cancelled', unknown: 'unknown'})[ticket.state],
      operationRef: ref('operation', [runId, 'admission', ticket.ticketId]), tool: null, toolRef: null, sequence: null,
      fence: count(ticket.fence) ? ticket.fence : null, modelOrdinal, dispatched: ticket.state === 'dispatched' ? true : null,
      code: null, codeRef: null, atMs, clockRef: atMs === null ? null : ref('clock', 'admission-owner-wall-clock'),
      durationMs: ticket.state === 'admitted' && instant(ticket.createdAt) && atMs !== null && atMs >= ticket.createdAt && duration(atMs - ticket.createdAt) ? atMs - ticket.createdAt : null,
      durationBasis: 'unknown'};
    if (event.durationMs !== null) event.durationBasis = 'recorded-queue-to-admission';
    const previous = seen.get(event.eventRef);
    if (previous && !equal(previous, event)) fail('DIAGNOSTIC_EVENT_CONFLICT');
    if (!previous) {seen.set(event.eventRef, event); events.push(event);} else duplicates++;
  }
  return {events, duplicates};
}

function knownDelivery(facts, runId, rootId) {
  const empty = {state: 'not-observed', partCount: 0, finalCommitted: false, reportReadable: false,
    firstCallRef: null, receiptRefs: []};
  if (!record(facts) || facts.runId !== runId || facts.rootId !== rootId) return empty;
  const ids = new Map();
  for (const receipt of Array.isArray(facts.parts) ? facts.parts : []) {
    if (!record(receipt) || receipt.runId !== runId || receipt.rootId !== rootId ||
        !boundedString(receipt.callId) || !Number.isSafeInteger(receipt.ordinal) || receipt.ordinal < 1 || receipt.ordinal > 32) continue;
    const entry = {ordinal: receipt.ordinal, callRef: ref('operation', [runId, 'tool', receipt.callId])};
    const old = ids.get(receipt.ordinal);
    if (old && !equal(old, entry)) fail('DIAGNOSTIC_DELIVERY_CONFLICT');
    ids.set(receipt.ordinal, entry);
  }
  const parts = [...ids.values()].sort((a, b) => a.ordinal - b.ordinal);
  const contiguous = parts.every((part, index) => part.ordinal === index + 1);
  if (!contiguous) fail('DIAGNOSTIC_DELIVERY_GAP');
  const finalCommitted = facts.finalCommitted === true;
  return {state: parts.length || finalCommitted ? 'delivered' : 'not-observed', partCount: parts.length, finalCommitted,
    reportReadable: facts.reportReadable === true, firstCallRef: parts[0]?.callRef ?? null,
    receiptRefs: parts.map(part => ref('receipt', [runId, 'delivery', part.ordinal, part.callRef]))};
}

/** Read-only projection of native metadata. Unknown root/event fields never enter the receipt. */
export function diagnoseRun(input) {
  if (!record(input) || !boundedString(input.runId) || !boundedString(input.rootId) ||
      !Array.isArray(input.events) || input.events.length > 10000) fail('INVALID_DIAGNOSTIC_INPUT');
  const {runId, rootId} = input;
  const events = [], identities = new Map();
  let fence = null, duplicateEvents = 0, ignoredEvents = 0;
  for (const [index, source] of input.events.entries()) {
    const eventFence = record(source) && source.runId === runId && source.rootId === rootId && count(source.fence) ? source.fence : fence;
    if (eventFence !== null) fence = Math.max(fence ?? 0, eventFence);
    const event = projectEvent(source, {runId, rootId, fence: eventFence, index});
    if (!event) {ignoredEvents++; continue;}
    const previous = identities.get(event.eventRef);
    // A recovery log may move the same settled logical event to a new source
    // sequence/fence. Those positions are not a second model/tool execution.
    if (previous && !equal({...previous, sequence: null, fence: null}, {...event, sequence: null, fence: null})) fail('DIAGNOSTIC_EVENT_CONFLICT');
    if (previous) {duplicateEvents++; continue;}
    identities.set(event.eventRef, event); events.push(event);
  }
  const checkpoint = checkpointProjection(input.checkpoint, runId, rootId);
  const admission = admissionEvents(input.admissions ?? [], runId, rootId);
  duplicateEvents += Math.max(0, admission.duplicates);
  const delivery = knownDelivery(input.delivery, runId, rootId);
  const operations = new Map();
  for (const event of events) {
    if (!['tool_proposal', 'tool_result', 'model_proposal', 'summary_proposal', 'model_route_boundary', 'model_protocol_rejected'].includes(event.type)) continue;
    const operation = operations.get(event.operationRef) ?? {operationRef: event.operationRef, stage: event.stage, tool: event.tool,
      state: event.state, start: null, finish: null, durationMs: null, durationBasis: 'unknown', lastEventRef: event.eventRef};
    if (event.type === 'tool_proposal' && operation.start === null) operation.start = event;
    if (event.type !== 'tool_proposal') operation.finish = event;
    operation.state = event.state; operation.lastEventRef = event.eventRef;
    if (event.durationMs !== null) {operation.durationMs = event.durationMs; operation.durationBasis = event.durationBasis;}
    operations.set(event.operationRef, operation);
  }
  for (const operation of operations.values()) {
    if (operation.durationMs === null && operation.start?.atMs !== null && operation.start?.atMs !== undefined &&
        operation.finish?.atMs !== null && operation.finish?.atMs !== undefined &&
        operation.start.clockRef === operation.finish.clockRef && duration(operation.finish.atMs - operation.start.atMs)) {
      operation.durationMs = operation.finish.atMs - operation.start.atMs; operation.durationBasis = 'same-clock-observations';
    }
    if (operation.state === 'running' && checkpoint?.ownerActive !== true) operation.state = 'unknown';
  }
  const tickets = new Map();
  for (const event of admission.events) {
    const old = tickets.get(event.operationRef);
    if (!old || (event.atMs ?? -1) >= (old.atMs ?? -1)) tickets.set(event.operationRef, event);
  }
  const activeTickets = [...tickets.values()].filter(event => ['queued', 'admitted', 'dispatched', 'unknown'].includes(event.observation));
  let execution = {state: 'unknown', reason: 'checkpoint-not-observed', checkpoint: checkpoint?.phase ?? 'unknown',
    localStatus: checkpoint?.status ?? 'unknown', pendingExternalOutcome: checkpoint?.pendingExternalOutcome ?? false,
    code: checkpoint?.code ?? null, codeRef: checkpoint?.codeRef ?? null};
  if (checkpoint) {
    if (checkpoint.status !== 'active') execution = {...execution, state: statuses.has(checkpoint.status) ? checkpoint.status : 'unknown', reason: 'session-terminal-state'};
    else if (activeTickets.some(ticket => ticket.observation === 'queued')) execution = {...execution, state: 'queued', reason: 'admission-queue'};
    else if (checkpoint.phase === 'awaiting-response') execution = {...execution, state: 'waiting', reason: 'user-response'};
    else if (checkpoint.ownerActive) execution = {...execution, state: 'running', reason: 'active-session-owner'};
    else execution = {...execution, state: 'unknown', reason: checkpoint.pendingExternalOutcome ? 'external-outcome-unresolved' : 'no-active-worker'};
  }
  const notices = ['native-model-duration-may-include-admission', 'source-order-is-not-global-time', 'metadata-does-not-prove-answer-quality'];
  if (events.some(event => event.atMs === null)) notices.push('native-event-timestamps-unavailable');
  if (admission.events.length && !admission.events.some(event => event.durationBasis === 'recorded-queue-to-admission')) notices.push('queue-duration-not-separable-from-ticket-lifetime');
  const firstLog = delivery.firstCallRef ? events.find(event => event.operationRef === delivery.firstCallRef && event.type === 'tool_result' && event.state === 'completed') : null;
  const start = events.find(event => ['run_started', 'run_resumed'].includes(event.type));
  const firstDeliveryObservationLatencyMs = firstLog?.atMs !== null && firstLog?.atMs !== undefined && start?.atMs !== null &&
    start?.atMs !== undefined && firstLog.clockRef === start.clockRef && duration(firstLog.atMs - start.atMs) ? firstLog.atMs - start.atMs : null;
  if (delivery.state === 'delivered') {
    const confirmed = {eventRef: ref('event', [runId, 'committed-first-delivery']), source: 'delivery',
    type: 'first_delivery_confirmed', observation: 'committed-receipt', stage: 'first-delivery', state: 'delivered',
    operationRef: delivery.firstCallRef, tool: null, toolRef: null, sequence: firstLog?.sequence ?? null,
    fence: null, modelOrdinal: null, dispatched: null, code: null, codeRef: null,
      atMs: firstLog?.atMs ?? null, clockRef: firstLog?.clockRef ?? null, durationMs: null, durationBasis: 'unknown'};
    events.splice(firstLog ? events.indexOf(firstLog) + 1 : events.length, 0, confirmed);
  }
  // Associate admission observations with their original model reservation,
  // without pretending that independent clock domains share a global clock.
  const all = [], attachedAdmissions = new Set();
  for (const event of events) {
    const related = event.source === 'timeline' && event.modelOrdinal !== null ? admission.events.filter(ticket =>
      ticket.modelOrdinal === event.modelOrdinal && !attachedAdmissions.has(ticket.eventRef)) : [];
    for (const ticket of related.filter(ticket => ['queued', 'admitted', 'dispatched'].includes(ticket.observation))) {
      all.push(ticket); attachedAdmissions.add(ticket.eventRef);
    }
    all.push(event);
    for (const ticket of related.filter(ticket => !attachedAdmissions.has(ticket.eventRef))) {
      all.push(ticket); attachedAdmissions.add(ticket.eventRef);
    }
  }
  all.push(...admission.events.filter(ticket => !attachedAdmissions.has(ticket.eventRef)));
  if (checkpoint) all.push({eventRef: ref('event', [runId, 'session-checkpoint']), source: 'session', type: 'session_checkpoint',
    observation: checkpoint.phase, stage: checkpoint.phase === 'terminal' ? 'finalization' : 'run', state: execution.state,
    operationRef: null, tool: checkpoint.inFlightTool, toolRef: null, sequence: null, fence: null, modelOrdinal: null,
    dispatched: null, code: checkpoint.code, codeRef: checkpoint.codeRef, atMs: null, clockRef: null, durationMs: null, durationBasis: 'unknown'});
  const timeline = all.map((event, index) => ({ordinal: index + 1, ...event}));
  const operationList = [...operations.values()].map(({start, finish, ...operation}) => operation);
  const stages = DIAGNOSTIC_STAGES.map(stage => {
    const relevant = timeline.filter(event => event.stage === stage), measured = operationList.filter(operation => operation.stage === stage);
    const queueTimes = stage === 'queue' ? admission.events.filter(event => event.durationMs !== null) : [];
    const durations = [...measured, ...queueTimes].filter(operation => operation.durationMs !== null);
    const latest = relevant.at(-1);
    const pending = measured.find(operation => operation.state === 'unknown');
    return {stage, state: pending && latest?.state === 'running' ? 'unknown' : latest?.state ?? 'not-observed', eventCount: relevant.length,
      operationCount: measured.length, measuredOperationCount: durations.length,
      knownDurationMs: durations.length ? Number(durations.reduce((sum, operation) => sum + operation.durationMs, 0).toFixed(3)) : null,
      unknownDurationCount: measured.filter(operation => operation.durationMs === null).length};
  });
  const slowest = operationList.filter(operation => operation.durationMs !== null).sort((a, b) => b.durationMs - a.durationMs || a.operationRef.localeCompare(b.operationRef))[0] ?? null;
  let blockedAt = null;
  if (execution.state === 'queued') blockedAt = {stage: 'queue', state: 'queued', reason: 'admission-queue', operationRef: activeTickets.find(ticket => ticket.observation === 'queued')?.operationRef ?? null};
  else if (execution.pendingExternalOutcome && !checkpoint?.ownerActive) {
    const unsettled = [...operationList].reverse().find(operation => operation.state === 'unknown');
    const stage = checkpoint?.inFlightStage ?? (checkpoint?.modelOutcomeUnknown ? 'model' : unsettled?.stage ?? 'run');
    blockedAt = {stage, state: 'unknown', reason: 'external-outcome-unresolved',
      operationRef: unsettled?.stage === stage ? unsettled.operationRef : null};
  }
  else if (execution.state === 'failed') {
    const failed = [...operationList].reverse().find(operation => ['failed', 'unknown'].includes(operation.state));
    blockedAt = {stage: failed?.stage ?? 'finalization', state: 'failed', reason: 'session-failed', operationRef: failed?.operationRef ?? null};
  } else if (['running', 'unknown', 'waiting'].includes(execution.state)) {
    const pending = [...operationList].reverse().find(operation => ['running', 'unknown'].includes(operation.state));
    blockedAt = {stage: checkpoint?.phase === 'model-reserved' ? 'model' : checkpoint?.inFlightStage ?? pending?.stage ?? 'run',
      state: execution.state, reason: execution.reason, operationRef: pending?.operationRef ?? null};
  }
  const availability = {};
  for (const key of ['timeline', 'session', 'admission', 'delivery', 'publication', 'report']) {
    availability[key] = ['available', 'unavailable', 'not-applicable'].includes(input.availability?.[key]) ? input.availability[key] : 'not-applicable';
  }
  const receipt = {schemaVersion: 'run-diagnostics@1', runRef: ref('run', runId), rootRef: ref('run', rootId),
    provenance: {mode: input.mode === 'existing-project-readonly' ? 'existing-project-readonly' : 'metadata-replay',
      execution: false, replayTools: false, answerQualityEvaluated: false, availability},
    execution, delivery: {...delivery, firstDeliveryObservationLatencyMs},
    counts: {events: timeline.length, duplicateEvents, ignoredEvents, operations: operationList.length,
      modelAttempts: checkpoint?.modelAttempts ?? null, toolAttempts: checkpoint?.toolAttempts ?? null},
    blockedAt, slowestRecordedOperation: slowest, stages, operations: operationList, timeline, notices,
    redaction: {version: 1, identities: 'sha256-pseudonyms', toolNames: 'fixed-public-allowlist', errors: 'fixed-code-allowlist',
      payloads: 'omitted', prompts: 'omitted', reasoning: 'omitted', rawLogs: 'omitted'}};
  return {...receipt, receiptSha256: hash(receipt)};
}

export function queryDiagnosticTimeline(receipt, {stage, state, after = 0, limit = 100} = {}) {
  if (receipt?.schemaVersion !== 'run-diagnostics@1' || stage !== undefined && !DIAGNOSTIC_STAGES.includes(stage) ||
      state !== undefined && !statuses.has(state) || !Number.isSafeInteger(after) || after < 0 ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 1000) fail('INVALID_DIAGNOSTIC_QUERY');
  const selected = receipt.timeline.filter(event => event.ordinal > after && (stage === undefined || event.stage === stage) &&
    (state === undefined || event.state === state));
  const entries = selected.slice(0, limit);
  return {schemaVersion: 'run-diagnostic-query@1', runRef: receipt.runRef, receiptSha256: receipt.receiptSha256,
    entries, nextAfter: selected.length > limit ? entries.at(-1).ordinal : null};
}

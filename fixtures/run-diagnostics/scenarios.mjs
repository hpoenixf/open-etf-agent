// Constructed metadata only. No real user, holdings, provider or original log.
const runId = 'synthetic-diagnostic-run', rootId = runId;
export function fixedReplay() {
  const events = [];
  const add = (type, fields = {}) => events.push({runId, rootId, sequence: events.length + 1,
    type, clockDomain: 'synthetic-one-process-monotonic', ...fields});
  add('run_resumed', {fence: 1, atMs: 0});
  add('model_proposal', {modelOrdinal: 1, kind: 'calls', durationMs: 25, atMs: 25});
  add('tool_proposal', {callId: 'intent', name: 'select_research_intent', atMs: 30});
  add('tool_result', {callId: 'intent', name: 'select_research_intent', status: 'succeeded', dispatched: true, durationMs: 10, atMs: 40});
  add('model_proposal', {modelOrdinal: 2, kind: 'calls', durationMs: 40, atMs: 80});
  add('tool_proposal', {callId: 'search', name: 'public_web_search', atMs: 90});
  add('tool_result', {callId: 'search', name: 'public_web_search', status: 'succeeded', dispatched: true, durationMs: 5000, atMs: 5090});
  add('model_proposal', {modelOrdinal: 3, kind: 'calls', durationMs: 9000, atMs: 14090});
  add('tool_proposal', {callId: 'page', name: 'read_page', atMs: 14100});
  add('tool_result', {callId: 'page', name: 'read_page', status: 'succeeded', dispatched: true, durationMs: 150, atMs: 14250});
  add('tool_proposal', {callId: 'part', name: 'send_answer_part', atMs: 14260});
  add('tool_result', {callId: 'part', name: 'send_answer_part', status: 'succeeded', dispatched: true, durationMs: 20, atMs: 14280});
  add('file_saved', {atMs: 14300});
  add('run_finished', {status: 'completed', atMs: 14310});
  const ticket = {ticketId: 'synthetic-ticket', runId, rootId, modelOrdinal: 1, fence: 1, createdAt: 100000};
  return {schemaVersion: 'run-diagnostic-replay@1', runId, rootId, events,
    checkpoint: {runId, rootId, status: 'completed', ownerActive: false, rootUsage: {model: 3, tool: 4},
      snapshot: {phase: 'terminal', gatewayOutcome: 'settled', unknownEffects: [], partialEffects: [], code: null}},
    admissions: [{...ticket, state: 'queued', updatedAt: 100000}, {...ticket, state: 'admitted', updatedAt: 101000},
      {...ticket, state: 'dispatched', updatedAt: 101001}, {...ticket, state: 'completed', updatedAt: 110000}],
    delivery: {runId, rootId, parts: [{runId, rootId, callId: 'part', ordinal: 1}], finalCommitted: true, reportReadable: true},
    availability: {session: 'available', timeline: 'available', admission: 'available', delivery: 'available', publication: 'available', report: 'available'}};
}

export function queuedReplay() {
  const input = fixedReplay();
  input.events = input.events.slice(0, 1);
  input.admissions = input.admissions.slice(0, 1);
  input.checkpoint.status = 'active'; input.checkpoint.ownerActive = true;
  input.checkpoint.snapshot.phase = 'model-reserved'; input.checkpoint.snapshot.gatewayOutcome = 'unknown';
  input.delivery.parts = []; input.delivery.finalCommitted = false; input.delivery.reportReadable = false;
  return input;
}

export function unknownReplay() {
  const input = fixedReplay();
  input.events.push({runId, rootId, type: 'tool_proposal', sequence: 15, name: 'external_mutation', callId: 'unsettled'});
  input.checkpoint.status = 'failed'; input.checkpoint.snapshot.phase = 'terminal';
  input.checkpoint.snapshot.code = 'TOOL_OUTCOME_UNKNOWN'; input.checkpoint.snapshot.unknownEffects = [null];
  input.checkpoint.snapshot.inFlight = {name: 'external_mutation'};
  return input;
}

import test from 'node:test';
import assert from 'node:assert/strict';
import {diagnoseRun, queryDiagnosticTimeline} from '../src/run-diagnostics.mjs';
import {fixedReplay, queuedReplay, unknownReplay} from '../fixtures/run-diagnostics/scenarios.mjs';

test('fixed native-event replay joins intent, evidence, model, delivery and finalization and identifies the measured slow span', () => {
  const input = fixedReplay(), before = structuredClone(input);
  const receipt = diagnoseRun(input);
  assert.deepEqual(input, before);
  assert.equal(receipt.execution.state, 'completed');
  assert.equal(receipt.delivery.state, 'delivered');
  assert.equal(receipt.delivery.partCount, 1);
  assert.equal(receipt.delivery.firstDeliveryObservationLatencyMs, 14280);
  assert.equal(receipt.slowestRecordedOperation.stage, 'model');
  assert.equal(receipt.slowestRecordedOperation.durationMs, 9000);
  assert.equal(receipt.stages.find(stage => stage.stage === 'evidence').knownDurationMs, 5150);
  assert.equal(receipt.stages.find(stage => stage.stage === 'queue').knownDurationMs, 1000);
  assert.equal(receipt.blockedAt, null);
  assert.equal(receipt.provenance.execution, false);
  assert.equal(receipt.timeline.find(event => event.type === 'run_finished').state, 'unknown');
  assert.equal(receipt.timeline.at(-1).source, 'session');
});

test('duplicate events do not duplicate operations, stage durations or committed parts', () => {
  const input = fixedReplay(), baseline = diagnoseRun(input);
  input.events.splice(7, 0, structuredClone(input.events[6]));
  input.delivery.parts.push(structuredClone(input.delivery.parts[0]));
  const result = diagnoseRun(input);
  assert.equal(result.counts.duplicateEvents, 1);
  assert.equal(result.counts.events, baseline.counts.events);
  assert.equal(result.counts.operations, baseline.counts.operations);
  assert.deepEqual(result.stages, baseline.stages);
  assert.deepEqual(result.delivery, baseline.delivery);
  input.events[7].durationMs++;
  assert.throws(() => diagnoseRun(input), /DIAGNOSTIC_EVENT_CONFLICT/);
});

test('recovery source sequences can repeat across fenced attempts without conflating model ordinals', () => {
  const input = fixedReplay();
  input.events.push({runId: input.runId, rootId: input.rootId, type: 'run_resumed', fence: 2, sequence: 1});
  input.events.push({runId: input.runId, rootId: input.rootId, type: 'model_proposal', modelOrdinal: 4, sequence: 2,
    kind: 'final', durationMs: 123});
  const result = diagnoseRun(input);
  assert.equal(result.operations.filter(operation => operation.stage === 'model').length, 4);
  assert.equal(result.timeline.filter(event => event.type === 'run_resumed').length, 2);
  assert.equal(result.counts.duplicateEvents, 0);
});

test('queue, running, failed, unknown and delivered facts stay distinct', () => {
  const queue = diagnoseRun(queuedReplay());
  assert.equal(queue.execution.state, 'queued'); assert.equal(queue.blockedAt.stage, 'queue');
  const running = queuedReplay(); running.admissions[0].state = 'dispatched';
  assert.equal(diagnoseRun(running).execution.state, 'running');
  const unknown = diagnoseRun(unknownReplay());
  assert.equal(unknown.execution.state, 'failed');
  assert.equal(unknown.execution.pendingExternalOutcome, true);
  assert.equal(unknown.blockedAt.state, 'unknown');
  assert.equal(unknown.blockedAt.stage, 'tool');
  assert.equal(unknown.delivery.state, 'delivered');
  assert.equal(unknown.delivery.partCount, 1);
  assert.equal(unknown.provenance.replayTools, false);
});

test('terminal cleanup without inFlight locates an unsettled tool or keeps its stage unknown, never assumes model', () => {
  const input = unknownReplay();
  delete input.checkpoint.snapshot.inFlight;
  const result = diagnoseRun(input);
  assert.equal(result.blockedAt.stage, 'tool');
  assert.equal(result.blockedAt.state, 'unknown');
  assert.ok(result.blockedAt.operationRef);
  input.events.pop();
  assert.equal(diagnoseRun(input).blockedAt.stage, 'run');
  input.checkpoint.snapshot.gatewayOutcome = 'unknown';
  assert.equal(diagnoseRun(input).blockedAt.stage, 'model');
});

test('completed or final model text does not prove delivery, and a log cannot override Session state', () => {
  const input = fixedReplay();
  input.delivery.parts = []; input.delivery.finalCommitted = false; input.delivery.reportReadable = false;
  assert.equal(diagnoseRun(input).delivery.state, 'not-observed');
  assert.equal(diagnoseRun(input).stages.find(stage => stage.stage === 'first-delivery').state, 'not-observed');
  input.checkpoint.status = 'failed'; input.checkpoint.snapshot.code = 'EXECUTION_FAILED';
  assert.equal(diagnoseRun(input).execution.state, 'failed');
  delete input.checkpoint;
  assert.equal(diagnoseRun(input).execution.state, 'unknown');
});

test('missing timestamps and cross-clock observations never fabricate durations or first delivery latency', () => {
  const input = fixedReplay();
  delete input.events[6].durationMs;
  assert.equal(diagnoseRun(input).operations.find(operation => operation.tool === 'public_web_search').durationMs, 5000);
  input.events[6].clockDomain = 'another-process-monotonic';
  assert.equal(diagnoseRun(input).operations.find(operation => operation.tool === 'public_web_search').durationMs, null);
  input.events.forEach(event => {delete event.atMs; delete event.clockDomain;});
  input.admissions = input.admissions.slice(-1); // only the current persisted ticket, as in actual Projects
  const result = diagnoseRun(input);
  assert.equal(result.delivery.firstDeliveryObservationLatencyMs, null);
  assert.equal(result.stages.find(stage => stage.stage === 'queue').knownDurationMs, null);
  assert.ok(result.notices.includes('queue-duration-not-separable-from-ticket-lifetime'));
  assert.equal(result.slowestRecordedOperation.durationMs, 9000);
});

test('redaction rebuilds fields and never emits arbitrary IDs, names, errors, prompts, holdings or reasoning', () => {
  const input = fixedReplay();
  const secret = 'SYNTHETIC_SECRET_DO_NOT_EXPORT';
  input.question = secret; input.holdings = {shares: secret}; input.apiKey = secret;
  for (const event of input.events) {
    event.payload = {question: secret, messages: secret, arguments: secret, reasoning: secret};
    event.eventId = secret + event.sequence;
    event.code = secret;
    event.clockDomain = secret;
  }
  input.events[5].name = 'synthetic_secret_do_not_export';
  input.events[6].name = 'synthetic_secret_do_not_export';
  input.events[5].callId = secret; input.events[6].callId = secret;
  input.checkpoint.snapshot.code = secret;
  const result = diagnoseRun(input), text = JSON.stringify(result);
  assert.doesNotMatch(text, /SYNTHETIC_SECRET_DO_NOT_EXPORT|synthetic_secret_do_not_export/);
  assert.doesNotMatch(text, /"arguments"|"messages"|"question"|"holdings"|"apiKey"/);
  assert.ok(result.timeline.some(event => event.tool === 'external-tool'));
  assert.ok(result.timeline.some(event => event.code === 'OTHER_FAILURE'));
  assert.match(result.runRef, /^run:[a-f0-9]{64}$/);
  const poison = fixedReplay(); poison.events[6].status = '__proto__';
  assert.equal(diagnoseRun(poison).timeline.find(event => event.sequence === 7).state, 'unknown');
});

test('foreign Runs, roots and unknown event types are ignored, with bounded deterministic receipt queries', () => {
  const input = fixedReplay();
  input.events.push({...input.events[0], runId: 'foreign'});
  input.events.push({...input.events[0], rootId: 'foreign'});
  input.events.push({...input.events[0], type: 'arbitrary-private-content'});
  const receipt = diagnoseRun(input);
  assert.equal(receipt.counts.ignoredEvents, 3);
  const first = queryDiagnosticTimeline(receipt, {stage: 'evidence', limit: 2});
  assert.equal(first.entries.length, 2);
  assert.ok(first.nextAfter > 0);
  const next = queryDiagnosticTimeline(receipt, {stage: 'evidence', after: first.nextAfter});
  assert.equal(next.entries.length, 2);
  assert.ok(next.entries.every(event => event.ordinal > first.nextAfter));
  assert.equal(next.receiptSha256, first.receiptSha256);
  assert.deepEqual(diagnoseRun(input), receipt);
  assert.throws(() => queryDiagnosticTimeline(receipt, {stage: 'private-text'}), /INVALID_DIAGNOSTIC_QUERY/);
});

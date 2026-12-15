import { verifyReportDeliveryState, publicReportAssessment } from '../artifacts/assessment.mts';
import { ORIGINAL_READ_CORRECTION } from '../runtime/run-control.mts';
import type { Call, Checkpoint, State, ToolResult } from './contracts.mts';
import type { Definition } from './definition.mts';
import type { RunRow } from './row-view.mts';
import { canonical, digest, fail, fields, parsed, MAX_CHECKPOINT_JSON } from './codec.mts';

// A transition may refuse this snapshot, never a Run. Session owns the fence,
// transaction, qualified view and write. Compare exactly the bounded bytes
// produced by its encoder, not a caller's object after an asynchronous wait.
type PriorRow = Pick<RunRow, 'run_id' | 'definition' | 'snapshot'>;
type Transition = { bytes: string } | { verifyDelivery: (basis: State) => string };
const sha = (value: unknown) => digest(canonical(value));

function verifyCorrection(row: PriorRow, prior: Checkpoint, snapshot: Checkpoint) {
  const proof = snapshot.result?.validation;
  if (proof?.schemaVersion === ORIGINAL_READ_CORRECTION) {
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
      proof.requestHash !== sha(call) ||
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
    const definition = parsed<Definition>(row.definition, 65536),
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
      proof.requestHash !== sha(call) ||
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
}

// Only degraded report delivery requires the original qualified Session view.
// Reconstruct the one consumed result for the existing report verifier; its
// projection is never persisted in place of the submitted checkpoint.
function deliveryTransition(
  bytes: string,
  snapshot: Checkpoint,
  call: Call,
  result: ToolResult
): Transition {
  return {
    verifyDelivery(basis) {
      const text = call.arguments.text;
      verifyReportDeliveryState(
        { ...basis, snapshot },
        { content: { text, assessment: publicReportAssessment(result.deliveryAssessment, text) } }
      );
      return bytes;
    }
  };
}

export function planCheckpointTransition(row: PriorRow, bytes: string): Transition {
  const prior = parsed<Checkpoint>(row.snapshot, MAX_CHECKPOINT_JSON);
  const snapshot = JSON.parse(bytes) as Checkpoint;
  verifyCorrection(row, prior, snapshot);
  if (snapshot.result?.deliveryAssessment) {
    const call = prior.proposal?.calls?.[prior.cursor]!;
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
    return deliveryTransition(bytes, consumed, call, snapshot.result);
  }
  if (prior.result?.deliveryAssessment && snapshot.phase === 'result-consumed') {
    if (
      canonical(snapshot.messages) !==
        canonical([
          ...prior.messages,
          { role: 'tool', callId: prior.result.callId, result: prior.result }
        ]) ||
      canonical(snapshot.host) !== canonical(prior.host) ||
      canonical(snapshot.proposal) !== canonical(prior.proposal)
    )
      fail('REPORT_DELIVERY_TRANSITION');
    const call = prior.proposal!.calls[0];
    return deliveryTransition(bytes, snapshot, call, prior.result);
  }
  return { bytes };
}

// Atomic refusal has its own write entry. Every result must be paired in the
// sealed order and attributed to one original adapter without dispatch.
export function validateGroupRefusal(row: PriorRow, bytes: string) {
  const snapshot = JSON.parse(bytes) as Checkpoint;
  const prior = parsed<Checkpoint>(row.snapshot, MAX_CHECKPOINT_JSON),
    calls = prior.proposal?.calls;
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
  const callIds = calls.map((call) => call.id);
  if (
    canonical(snapshot.messages.slice(0, prior.messages.length)) !== canonical(prior.messages) ||
    snapshot.messages.length !== prior.messages.length + calls.length ||
    canonical(snapshot.usedIds) !== canonical([...prior.usedIds, ...callIds]) ||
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
    usedIds: [...prior.usedIds, ...callIds],
    messages: snapshot.messages
  };
  if (canonical(expected) !== canonical(snapshot)) fail('GROUP_REFUSAL_STATE_CHANGED');
  const definition = parsed<Definition>(row.definition, 65536);
  const groupHash = sha(calls),
    orderedIds = canonical(callIds);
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
      v.runId !== row.run_id ||
      v.groupHash !== groupHash ||
      v.requestHash !== sha(call) ||
      canonical(v.callIds) !== orderedIds ||
      v.repairable !== true ||
      r.error !== v.code ||
      v.code !==
        (call.id === v.ownerCallId ? 'SPECIALIST_SINGLE_CALL_REQUIRED' : 'GROUP_NOT_DISPATCHED')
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

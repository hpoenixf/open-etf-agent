import assert from 'node:assert/strict';
import test from 'node:test';
import * as productRuntime from '../src/composition/runtime.mts';
import * as typed from '../src/runtime/run-control.mts';
import { createCancelledCheckpointEncoder } from '../src/session/checkpoint-profile.mts';

test('Run Control keeps its typed policy and reservation projection internal', () => {
  assert.equal(typed.ORIGINAL_READ_CORRECTION, 'builtin-original-read-validation@1');
  for (const name of [
    'controlErrorCode',
    'decideRunControl',
    'matchesOriginalReadCorrection',
    'projectReservationCancellation',
    'validateControlObservations'
  ]) {
    assert.equal(typeof typed[name], 'function', name);
    assert.equal(Object.hasOwn(productRuntime, name), false, name);
  }
  assert.equal(Object.hasOwn(productRuntime, 'ORIGINAL_READ_CORRECTION'), false);
  assert.deepEqual(Object.keys(productRuntime), [
    'cancelRuntimeCheckpoint',
    'confirmScheduledRun',
    'materializeScheduledRun',
    'projectModelReservation',
    'run',
    'submitRun',
    'validateGatewayOutcomeCheckpoint',
    'validateRuntimeCheckpoint'
  ]);
});

test('unsettled effects and more than one repair do not turn a tool refusal into a retry', () => {
  const fact = {
    kind: 'tool-result',
    answerProved: false,
    succeeded: false,
    dispatched: false,
    correctionProved: true,
    ownerWebUrlRefusalProved: false
  };
  assert.deepEqual(typed.decideRunControl(fact, { singleCall: true, corrections: 0 }), {
    action: 'continue',
    reason: 'LOCAL_CORRECTION'
  });
  assert.deepEqual(typed.decideRunControl(fact, { singleCall: true, corrections: 1 }), {
    action: 'stop',
    reason: 'CORRECTION_LIMIT'
  });
  for (const flag of ['hooks', 'partial', 'unknown']) {
    assert.deepEqual(typed.decideRunControl(fact, { singleCall: true, [flag]: true }), {
      action: 'stop',
      reason: 'TOOL_REJECTED'
    });
  }
  assert.throws(() => typed.decideRunControl({ kind: 'unsupported' }), {
    code: 'INVALID_CONTROL_FACT'
  });
});

test('a persisted local cleanup observation is not public-success proof', () => {
  const observation = {
    owner: 'result-readback',
    runId: 'run-a',
    status: 'unconfirmed',
    code: 'RESULT_READBACK_FAILED'
  };
  assert.doesNotThrow(() =>
    typed.validateControlObservations({ controlObservations: [observation] }, 'run-a')
  );
  assert.throws(
    () => typed.validateControlObservations({ controlObservations: [observation] }, 'run-b'),
    { message: 'INVALID_CONTROL_OBSERVATIONS' }
  );
  assert.deepEqual(typed.decideRunControl({ kind: 'finish-ack-missing' }), {
    action: 'unconfirmed',
    reason: 'FINISH_COMMIT_UNCONFIRMED'
  });
  assert.deepEqual(typed.decideRunControl({ kind: 'operator-cancel-at-model-reservation' }), {
    action: 'retain-reservation',
    status: 'unconfirmed',
    reason: 'CANCEL_COMMIT_UNCONFIRMED'
  });
});

for (const proved of [false, true]) {
  test(
    'the Runtime cancellation projection preserves the outcome; readback confirms=' + proved,
    () => {
      const proof = proved ? { kind: 'same-fence-persisted-cancellation' } : undefined;
      const previous = { status: 'active', code: null, gatewayOutcome: 'settled', answer: '' };
      const decision = typed.decideRunControl({
        kind: 'operator-cancel-at-model-reservation',
        proof
      });
      assert.deepEqual(typed.projectReservationCancellation(previous, proved), {
        ...previous,
        status: decision.status,
        code: decision.reason,
        gatewayOutcome: 'unknown'
      });
      assert.equal(previous.status, 'active');
    }
  );
}

test('the Session cancellation codec keeps a persisted dispatch exactly once', () => {
  const checkpoint = { schemaVersion: 'runtime-checkpoint@1', phase: 'tool-dispatched' };
  const encode = createCancelledCheckpointEncoder({
    maximumBytes: 1024,
    parse(bytes, maximum) {
      assert.equal(maximum, 1024);
      assert.equal(typeof bytes, 'string');
      return JSON.parse(bytes);
    },
    encode(next, terminal) {
      assert.equal(terminal, true);
      return JSON.stringify(next);
    }
  });
  const call = { id: 'q1', name: 'knowledge_query', arguments: { query: 'fixture' } };
  for (const dispatch of [
    { callId: 'call-a', name: 'fixture', details: { fixture: true } },
    { original: call, effective: call }
  ]) {
    const expected = { ...dispatch, status: 'unknown', dispatched: true };
    for (const unknownEffects of [undefined, [expected]]) {
      assert.deepEqual(
        JSON.parse(encode(JSON.stringify({ ...checkpoint, inFlight: dispatch, unknownEffects }))),
        {
          schemaVersion: checkpoint.schemaVersion,
          phase: 'terminal',
          status: 'cancelled',
          code: 'CANCELLED',
          unknownEffects: [expected]
        }
      );
    }
  }
  assert.throws(
    () =>
      encode(JSON.stringify({ ...checkpoint, inFlight: { effective: call }, unknownEffects: {} })),
    { code: 'INVALID_RUNTIME_CHECKPOINT' }
  );
});

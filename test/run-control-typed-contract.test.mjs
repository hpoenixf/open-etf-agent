import assert from 'node:assert/strict';
import test from 'node:test';
import * as compatible from '../src/run-control.mjs';
import * as typed from '../src/runtime/run-control.mts';

test('existing Run Control import exposes the typed implementation and no new public names', () => {
  assert.deepEqual(Object.keys(compatible), Object.keys(typed));
  for (const key of Object.keys(compatible)) assert.equal(compatible[key], typed[key]);
  assert.equal(typed.ORIGINAL_READ_CORRECTION, 'builtin-original-read-validation@1');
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

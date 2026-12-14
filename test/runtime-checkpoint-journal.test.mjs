import assert from 'node:assert/strict';
import test from 'node:test';
import { validateRuntimeCheckpoint } from '../src/composition/runtime.mts';

const question = 'Synthetic checkpoint journal test';
const definition = { question, limits: { maxRounds: 4, maxTools: 3 }, config: {} };
const call = (id) => ({ id, name: 'read_page', arguments: { page: 1, documentId: 'fixture' } });
const tool = (id) => ({ role: 'tool', callId: id, result: { callId: id, status: 'succeeded' } });
const ready = () => ({
  schemaVersion: 'runtime-checkpoint@1',
  phase: 'ready',
  status: 'active',
  code: null,
  answer: '',
  messages: [{ role: 'user', content: question }],
  usedIds: [],
  rounds: 0,
  toolsDispatched: 0,
  cursor: 0,
  partialEffects: [],
  unknownEffects: [],
  hookErrors: []
});
const inProgress = () => {
  const state = ready();
  const calls = [call('first'), call('second')];
  state.phase = 'result-consumed';
  state.rounds = 1;
  state.toolsDispatched = 1;
  state.cursor = 1;
  state.proposal = { kind: 'calls', calls: structuredClone(calls) };
  state.messages.push({ role: 'assistant', calls }, tool('first'));
  state.usedIds.push('first');
  return state;
};
const terminal = (status = 'completed') => {
  const state = inProgress();
  state.phase = 'terminal';
  state.status = status;
  state.cursor = 0;
  state.answer = status === 'completed' ? 'Retained original answer.' : '';
  state.code = status === 'failed' ? 'ADMISSION_UNKNOWN' : null;
  state.gatewayOutcome = status === 'failed' ? 'unknown' : 'settled';
  state.proposal = { kind: 'final', text: state.answer };
  state.messages.push(tool('second'));
  state.usedIds.push('second');
  state.toolsDispatched = 2;
  state.host = status === 'failed' ? null : { receipt: { id: 'original', bytes: 12 } };
  const {
    answer,
    code,
    rounds,
    toolsDispatched,
    unknownEffects,
    partialEffects,
    hookErrors,
    gatewayOutcome
  } = state;
  state.outcome = structuredClone({
    answer,
    code,
    status,
    rounds,
    toolsDispatched,
    unknownEffects,
    partialEffects,
    hookErrors,
    gatewayOutcome,
    receipt: state.host?.receipt ?? null
  });
  return state;
};

for (const [name, build, update = () => {}] of [
  ['a ready Run', ready],
  ['a partially consumed sealed group', inProgress],
  [
    'equivalent object key order in a paired call',
    inProgress,
    (s) => {
      s.proposal.calls[0] = {
        arguments: { documentId: 'fixture', page: 1 },
        name: 'read_page',
        id: 'first'
      };
    }
  ],
  [
    'a terminal receipt with reordered keys',
    terminal,
    (s) => {
      s.outcome.receipt = { bytes: 12, id: 'original' };
    }
  ],
  [
    'a terminal failure with null original host and retained unknown outcome',
    () => terminal('failed'),
    (s) => {
      // Historical dispatch shapes need not carry a top-level callId.
      s.unknownEffects.push({ original: call('second'), effective: call('second') });
      s.outcome.unknownEffects = structuredClone(s.unknownEffects);
    }
  ],
  [
    'a historical terminal without additive gateway or outcome facts',
    terminal,
    (s) => {
      delete s.gatewayOutcome;
      delete s.outcome;
    }
  ]
]) {
  test('public Runtime accepts and does not change ' + name, () => {
    const original = build();
    update(original);
    const before = structuredClone(original);
    assert.equal(validateRuntimeCheckpoint(original, definition), undefined);
    assert.deepEqual(original, before);
  });
}

for (const [name, code, build, corrupt] of [
  [
    'schema',
    'INVALID_RUNTIME_CHECKPOINT',
    ready,
    (s) => {
      s.schemaVersion = 'unrecognized';
    }
  ],
  [
    'bad counter',
    'INVALID_RUNTIME_CHECKPOINT',
    ready,
    (s) => {
      s.rounds = '1';
    }
  ],
  [
    'exceeded tool limit',
    'INVALID_RUNTIME_CHECKPOINT',
    ready,
    (s) => {
      s.toolsDispatched = 4;
    }
  ],
  [
    'duplicate used ID',
    'INVALID_RUNTIME_CHECKPOINT',
    inProgress,
    (s) => {
      s.usedIds.push('first');
    }
  ],
  [
    'unknown used ID',
    'INVALID_PAIRED_CHECKPOINT',
    inProgress,
    (s) => {
      s.usedIds.push('unknown');
    }
  ],
  [
    'out-of-order tool frame',
    'INVALID_PAIRED_CHECKPOINT',
    inProgress,
    (s) => {
      s.messages[2] = tool('second');
    }
  ],
  [
    'mismatched receipt identity',
    'INVALID_PAIRED_CHECKPOINT',
    inProgress,
    (s) => {
      s.messages[2].result.callId = 'second';
    }
  ],
  [
    'missing original usage',
    'INVALID_PAIRED_CHECKPOINT',
    inProgress,
    (s) => {
      s.usedIds = [];
    }
  ],
  [
    'mismatched cursor',
    'INVALID_PAIRED_CHECKPOINT',
    inProgress,
    (s) => {
      s.cursor = 0;
    }
  ],
  [
    'mismatched sealed group',
    'INVALID_PAIRED_CHECKPOINT',
    inProgress,
    (s) => {
      s.proposal.calls[0].arguments.page = 9;
    }
  ],
  [
    'duplicate call in successive groups',
    'INVALID_PAIRED_CHECKPOINT',
    terminal,
    (s) => {
      s.messages.push({ role: 'assistant', calls: [call('first')] }, tool('first'));
    }
  ],
  [
    'partial group discarded by final',
    'INVALID_PAIRED_CHECKPOINT',
    inProgress,
    (s) => {
      s.proposal = { kind: 'final', text: '' };
    }
  ],
  [
    'open group followed by a later frame',
    'INVALID_PAIRED_CHECKPOINT',
    inProgress,
    (s) => {
      s.messages.push({ role: 'assistant', calls: [call('third')] });
    }
  ],
  [
    'malformed proposal call',
    'INVALID_CALL',
    inProgress,
    (s) => {
      s.messages[1].calls[0].id = false;
    }
  ],
  [
    'wrong committed result',
    'INVALID_RUNTIME_CHECKPOINT',
    inProgress,
    (s) => {
      s.phase = 'result-committed';
      s.result = { callId: 'incorrect' };
    }
  ],
  [
    'changed final answer',
    'INVALID_TERMINAL_OUTCOME',
    terminal,
    (s) => {
      s.outcome.answer = 'Replacement';
    }
  ],
  [
    'different terminal receipt',
    'INVALID_TERMINAL_OUTCOME',
    terminal,
    (s) => {
      s.outcome.receipt = null;
    }
  ],
  [
    'invented gateway outcome',
    'INVALID_GATEWAY_OUTCOME',
    terminal,
    (s) => {
      s.gatewayOutcome = 'invented';
    }
  ],
  [
    'different outcome gateway',
    'INVALID_TERMINAL_OUTCOME',
    terminal,
    (s) => {
      s.outcome.gatewayOutcome = 'unknown';
    }
  ]
]) {
  test('public Runtime rejects ' + name + ' with the historical code', () => {
    const original = build();
    corrupt(original);
    const before = structuredClone(original);
    assert.throws(() => validateRuntimeCheckpoint(original, definition), { code });
    assert.deepEqual(original, before);
  });
}

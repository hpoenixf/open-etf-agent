import assert from 'node:assert/strict';
import test from 'node:test';
import {
  INTERACTION_ROWS_SQL,
  RESPONSE_ROW_SQL,
  readSessionResponseAsync,
  validateStoredInteractions,
  validateStoredResponse
} from '../src/session-response-rows.mjs';

const state = {
  runId: 'run-1',
  rootId: 'run-1',
  parentRunId: null,
  definition: {
    config: { interaction: { schemaVersion: 'human-interaction@1', maxQuestions: 3 } }
  },
  snapshot: { phase: 'ready' }
};

test('both profiles use scoped SQL and preserve a valid absent response', async () => {
  for (const interaction of [false, true]) {
    const seen = [];
    const tx = {
      async query(sql, args) {
        seen.push([sql, args]);
        return { rows: [] };
      }
    };
    const actual = await readSessionResponseAsync(tx, state, { interaction, parse: JSON.parse });
    const sync = interaction
      ? (validateStoredInteractions([], state, JSON.parse).at(-1) ?? null)
      : validateStoredResponse(undefined, state, JSON.parse);
    assert.equal(actual, sync);
    assert.equal(actual, null);
    assert.deepEqual(seen, [[interaction ? INTERACTION_ROWS_SQL : RESPONSE_ROW_SQL, ['run-1']]]);
  }
});

test('async ordinary and interaction readers reject missing and mismatched persisted facts', async () => {
  const awaiting = {
    ...state,
    snapshot: { phase: 'awaiting-response', responseQuestion: 'question-1' }
  };
  const missing = {
    async query() {
      return { rows: [] };
    }
  };
  await assert.rejects(
    readSessionResponseAsync(missing, awaiting, { interaction: false, parse: JSON.parse }),
    { code: 'INVALID_ORDINARY_RESPONSE' }
  );
  const mismatch = {
    async query() {
      return {
        rows: [
          {
            ordinal: 2,
            question_id: 'question-2',
            response_id: null,
            fact: '{"ordinal":1,"questionId":"question-1"}'
          }
        ]
      };
    }
  };
  await assert.rejects(
    readSessionResponseAsync(mismatch, state, { interaction: true, parse: JSON.parse }),
    { code: 'INVALID_HUMAN_INTERACTION' }
  );
});

test('stored response JSON is checked without coercing column values or swallowing parser failures', async () => {
  const row = { ordinal: '1', question_id: 'question-1', response_id: null, fact: '{}' };
  const parse = () => ({ ordinal: 1, questionId: 'question-1' });
  const tx = {
    async query() {
      return { rows: [row] };
    }
  };
  assert.throws(() => validateStoredInteractions([row], state, parse), {
    code: 'INVALID_HUMAN_INTERACTION'
  });
  await assert.rejects(readSessionResponseAsync(tx, state, { interaction: true, parse }), {
    code: 'INVALID_HUMAN_INTERACTION'
  });
  const error = new SyntaxError('unreadable stored fact');
  const broken = () => {
    throw error;
  };
  for (const interaction of [false, true]) {
    await assert.rejects(
      readSessionResponseAsync(tx, state, { interaction, parse: broken }),
      (cause) => cause === error
    );
  }
});

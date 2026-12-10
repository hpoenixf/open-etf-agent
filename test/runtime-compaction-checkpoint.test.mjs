import test from 'node:test';
import assert from 'node:assert/strict';
import { validateCompactionCheckpoint } from '../src/runtime/compaction-checkpoint.mjs';
import { sha256 } from '../src/source.mjs';

const definition = (n) => ({
  config: {
    workingInput: {
      compaction: { version: 'gateway-history-compaction@' + n, maxSummaryRounds: 2 }
    }
  }
});
const messages = [{ role: 'user', content: 'synthetic' }];
const summaryRequest = {
  schemaVersion: 'summary-request@1',
  messages,
  hash: sha256(JSON.stringify(messages))
};
const valid = (state, n) => validateCompactionCheckpoint({ messages, ...state }, definition(n));
const invalid = (state, n, code) => assert.throws(() => valid(state, n), { code });

test('historical summary request remains readable for profiles 1–3, never inferred for missing or unknown profiles', () => {
  for (const n of [1, 2, 3]) {
    valid({ purpose: 'compaction', summaryRequest }, n);
    invalid({ purpose: 'compaction' }, n, 'INVALID_SUMMARY_CHECKPOINT');
  }
  invalid({ summaryRequest }, 4, 'INVALID_SUMMARY_CHECKPOINT');
  invalid({ summaryRequest: { ...summaryRequest, hash: 'bad' } }, 2, 'INVALID_SUMMARY_CHECKPOINT');
});

test('frontier layout is profile-specific and does not accept later state in an older profile', () => {
  const v2 = { frontier: null, summaryAttempts: 1 };
  const v3 = { ...v2, noGainHash: null };
  valid({ compactionState: v2 }, 2);
  valid({ compactionState: v3 }, 3);
  invalid({ compactionState: v2 }, 1, 'INVALID_COMPACTION_STATE');
  invalid({ compactionState: v2 }, 3, 'INVALID_COMPACTION_STATE');
  invalid({ compactionState: v3 }, 2, 'INVALID_COMPACTION_STATE');
  invalid({ compactionState: { ...v3, summaryAttempts: 3 } }, 3, 'INVALID_COMPACTION_STATE');
});

test('working input checksum failure still precedes summary and frontier failures', () => {
  invalid(
    { working: { messages, hash: 'bad' }, summaryRequest: {}, compactionState: {} },
    3,
    'INVALID_WORKING_CHECKPOINT'
  );
});

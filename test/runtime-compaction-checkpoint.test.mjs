import test from 'node:test';
import assert from 'node:assert/strict';
import { validateCompactionCheckpoint } from '../src/runtime/compaction-checkpoint.mts';
import { sha256 } from '../src/artifacts/source.mts';
import { compactWorkingView as compatibilityCompaction } from '../src/runtime/compaction.mts';
import { compactWorkingView } from '../src/runtime/compaction.mts';

test('the old compaction import calls the actual strict TypeScript implementation', () => {
  assert.equal(compatibilityCompaction, compactWorkingView);
});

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

test('recovery validates an adopted frontier without mutating or inferring any persisted field', () => {
  const frontier = {
    schemaVersion: 'compaction-frontier@1',
    noteRef: 'note:sha256:' + 'a'.repeat(64),
    messageCount: 1,
    basisHash: 'b'.repeat(64)
  };
  const v3 = { frontier, summaryAttempts: 2, noGainHash: 'c'.repeat(64) };
  const before = JSON.stringify(v3);
  Object.freeze(frontier);
  Object.freeze(v3);
  valid({ compactionState: v3 }, 3);
  assert.equal(JSON.stringify(v3), before);
  invalid(
    { compactionState: { ...v3, frontier: { ...frontier, messageCount: 3 } } },
    3,
    'INVALID_COMPACTION_STATE'
  );
  invalid(
    { compactionState: { ...v3, frontier: { ...frontier, noteRef: 'forged' } } },
    3,
    'INVALID_COMPACTION_STATE'
  );
});

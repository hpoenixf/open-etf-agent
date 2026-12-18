import assert from 'node:assert/strict';
import test from 'node:test';
import { diversifyConversationRecall } from '../src/owner-memory/recall-ranking.mts';

test('only close neighbours are penalized and the strongest match and SQL tie order remain', () => {
  const rows = [
    [0.05, [0, 0.01, 0.12, 0.12]],
    [0.05, [0.01, 0, 0.12, 0.12]],
    [0.12, [0.12, 0.12, 0, 0.12]],
    [0.12, [0.12, 0.12, 0.12, 0]]
  ].map(([query_distance, candidate_distances], id) => ({
    id,
    query_distance,
    candidate_distances
  }));
  assert.deepEqual(
    diversifyConversationRecall(rows).map(({ id }) => id),
    [0, 2, 3, 1]
  );
});

test('missing distance metadata preserves the original bounded ranking without guessing', () => {
  const rows = Array.from({ length: 7 }, (_, id) => ({ id }));
  assert.deepEqual(diversifyConversationRecall(rows), rows.slice(0, 5));
  assert.deepEqual(diversifyConversationRecall([]), []);
});

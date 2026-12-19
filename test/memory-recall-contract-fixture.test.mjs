import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const source = new URL('../fixtures/memory/recall-conflicts.v1.json', import.meta.url);
const fixture = JSON.parse(await readFile(source, 'utf8'));
const times = ['2027-05-31T23:59:59Z', '2027-06-01T00:00:00Z', '2027-06-02T00:00:00Z'];
const tuitionId = 'synthetic-tuition-date';

// A fixed expectation contract, independent of any recall implementation.
function check(f) {
  assert.equal(f.schemaVersion, 'recall-conflicts@1');
  assert.equal(f.scope, 'synthetic-only');
  assert.deepEqual(f.at, times);
  assert.equal(f.capacity, 2);
  assert.equal(f.preferences.length, 10);
  assert.equal(new Set(f.preferences.map((p) => p.text.trim())).size, 10);
  const members = f.preferences.map((p, i) => {
    assert.equal(p.id, 'synthetic-summary-' + String(i + 1).padStart(2, '0'));
    assert.equal(p.intent, 'summary-first');
    assert.ok(p.text.trim());
    return p.id;
  });
  assert.equal(f.tuition.id, tuitionId);
  assert.equal(f.tuition.intent, 'tuition-deadline');
  assert.equal(f.tuition.expiresAt, times[1]);
  assert.deepEqual(f.expected.slotsBeforeExpiry, [
    { intent: 'summary-first', members },
    { intent: 'tuition-deadline', members: [tuitionId] }
  ]);
  assert.equal(f.expected.slotsBeforeExpiry.length, f.capacity);
  assert.deepEqual(
    f.expected.tuition,
    times.map((at) => ({
      at,
      id: tuitionId,
      state: Date.parse(at) >= Date.parse(f.tuition.expiresAt) ? 'expired' : 'active'
    }))
  );
  assert.equal(f.undated.id, 'synthetic-missing-date');
  assert.equal(Object.hasOwn(f.undated, 'expiresAt'), false);
  assert.deepEqual(f.expected.undated, { id: f.undated.id, state: 'unknown-date' });
  assert.deepEqual(
    f.assertions.map((a) => a.id),
    ['synthetic-early', 'synthetic-late']
  );
  const [a, b] = f.assertions;
  for (const row of [a, b]) {
    assert.equal(row.scope, 'synthetic-course');
    assert.equal(row.field, 'review-day');
    assert.equal(row.confirmedReplacement, null);
  }
  assert.notEqual(a.value, b.value);
  assert.ok(Date.parse(a.recordedAt) < Date.parse(b.recordedAt));
  assert.deepEqual(f.expected.conflict, {
    pair: [a.id, b.id],
    state: 'conflict-needs-confirmation',
    winner: null
  });
}
test('two expected slots keep one preference intent and the dated tuition constraint', () =>
  check(fixture));
for (const [label, mutate] of [
  ['dropped tuition', (f) => f.expected.slotsBeforeExpiry.pop()],
  ['broken member reference', (f) => (f.expected.slotsBeforeExpiry[0].members[0] = 'unknown')],
  ['active at the expiry instant', (f) => (f.expected.tuition[1].state = 'active')],
  ['expired before the boundary', (f) => (f.expected.tuition[0].state = 'expired')],
  ['missing date treated as active', (f) => (f.expected.undated.state = 'active')],
  ['missing date treated as expired', (f) => (f.expected.undated.state = 'expired')],
  ['different conflict scope', (f) => (f.assertions[1].scope = 'another-course')],
  ['newest assertion promoted', (f) => (f.expected.conflict.winner = f.assertions[1].id)]
])
  test('rejects ' + label, () => {
    const copy = structuredClone(fixture);
    mutate(copy);
    assert.throws(() => check(copy), assert.AssertionError);
  });

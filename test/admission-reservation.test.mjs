import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { readAdmissionReservation } from '../src/admission-reservation.mjs';

const before = {
  runId: 'fixture',
  rootId: 'fixture',
  owner: 'fixture-owner',
  fence: 7,
  leaseUntil: 100,
  status: 'active',
  rootStatus: 'active',
  rootUsage: { model: 1 },
  snapshot: { phase: 'model-reserved', rounds: 1, working: { hash: 'a'.repeat(64) } }
};

test('the shared reservation guard accepts an active reservation but rejects terminal and stale Session views', () => {
  assert.equal(readAdmissionReservation('fixture', true, before).inputHash, 'a'.repeat(64));
  for (const override of [
    { status: 'cancelled' },
    { rootStatus: 'cancelled' },
    { owner: null },
    { fence: 0 },
    { snapshot: { ...before.snapshot, phase: 'terminal' } }
  ]) {
    assert.throws(() => readAdmissionReservation('fixture', true, { ...before, ...override }), {
      code: 'ADMISSION_RESERVATION_REQUIRED'
    });
  }
});

test('compaction reserves round zero only with a matching summary hash', () => {
  const messages = [{ role: 'user', content: 'fixture' }];
  const hash = createHash('sha256').update(JSON.stringify(messages)).digest('hex');
  const value = {
    ...before,
    snapshot: {
      phase: 'model-reserved',
      rounds: 0,
      purpose: 'compaction',
      summaryRequest: { schemaVersion: 'summary-request@1', messages, hash }
    }
  };
  assert.equal(readAdmissionReservation('fixture', true, value).round, 0);
  const mismatch = {
    ...value,
    snapshot: {
      ...value.snapshot,
      summaryRequest: { ...value.snapshot.summaryRequest, hash: 'a'.repeat(64) }
    }
  };
  assert.throws(() => readAdmissionReservation('fixture', true, mismatch), {
    code: 'ADMISSION_RESERVATION_MISMATCH'
  });
});

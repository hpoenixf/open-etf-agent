import { runSessionEffectsAsync, runSessionEffectsSync } from './session-row-effects.mjs';

// Both adapters execute these effects under the original Session write lock.
// The owner supplies the existing checked checkpoint transformation.
export function* cancelSessionRootEffects(rootId, cancelledSnapshot) {
  const root = yield ['row', 'SELECT * FROM roots WHERE root_id=$1', rootId];
  if (!root) throw Object.assign(new Error('CORRUPT_ROOT'), { code: 'CORRUPT_ROOT' });
  if (root.status !== 'active') return;
  const active = yield ['rows', "SELECT * FROM runs WHERE root_id=$1 AND status='active'", rootId];
  for (const row of active) {
    yield [
      'change',
      "UPDATE runs SET snapshot=$1,status='cancelled',owner=NULL,lease_until=0 WHERE run_id=$2",
      cancelledSnapshot(row.snapshot),
      row.run_id
    ];
  }
  yield ['change', "UPDATE roots SET status='cancelled' WHERE root_id=$1", rootId];
}

function* cancelRunEffects(runId, cancelledSnapshot, validRunId) {
  if (!validRunId(runId))
    throw Object.assign(new Error('INVALID_RUN_ID'), { code: 'INVALID_RUN_ID' });
  const query = ['row', 'SELECT * FROM runs WHERE run_id=$1', runId];
  const row = yield query;
  if (!row) throw Object.assign(new Error('UNKNOWN_RUN'), { code: 'UNKNOWN_RUN' });
  yield* cancelSessionRootEffects(row.root_id, cancelledSnapshot);
  const settled = yield query;
  if (!settled) throw Object.assign(new Error('UNKNOWN_RUN'), { code: 'UNKNOWN_RUN' });
  return settled;
}

export function cancelSessionRootSync(db, rootId, cancelledSnapshot) {
  return runSessionEffectsSync(db, cancelSessionRootEffects(rootId, cancelledSnapshot));
}

export function cancelSessionRootAsync(transaction, rootId, cancelledSnapshot) {
  return runSessionEffectsAsync(transaction, cancelSessionRootEffects(rootId, cancelledSnapshot));
}

export function cancelSessionRunSync(db, runId, cancelledSnapshot, validRunId) {
  return runSessionEffectsSync(db, cancelRunEffects(runId, cancelledSnapshot, validRunId));
}

// Executes only inside the existing Session owner's write transaction. The
// caller must validate the retained profile and the settled row before commit.
export function cancelSessionRunAsync(transaction, runId, cancelledSnapshot, validRunId) {
  return runSessionEffectsAsync(
    transaction,
    cancelRunEffects(runId, cancelledSnapshot, validRunId)
  );
}

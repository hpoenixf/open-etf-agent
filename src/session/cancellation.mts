import { runSessionEffectsAsync, runSessionEffectsSync } from './row-effects.mts';
import type { Effect, EffectResult, SyncRows, AsyncTransaction } from './row-effects.mts';
import type { RunRow, RootRow } from './row-view.mts';

type EncodeCancellation = (snapshot: string) => string;
type ValidateId = (value: string) => boolean;
type Statements<T> = Generator<Effect, T, EffectResult>;

// The SQL interpreter returns a union of result kinds. Keep the row/cardinality
// bindings at the point where we can see which statement produces each value.

// Both adapters execute these effects under the original Session write lock.
// The owner supplies the existing checked checkpoint transformation.
export function* cancelSessionRootEffects(
  rootId: string,
  cancelledSnapshot: EncodeCancellation
): Statements<void> {
  const root = (yield ['row', 'SELECT * FROM roots WHERE root_id=$1', rootId]) as
    RootRow | undefined;
  if (!root) throw Object.assign(new Error('CORRUPT_ROOT'), { code: 'CORRUPT_ROOT' });
  if (root.status !== 'active') return;
  const active = (yield [
    'rows',
    "SELECT * FROM runs WHERE root_id=$1 AND status='active'",
    rootId
  ]) as RunRow[];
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

function* cancelRunEffects(
  runId: string,
  cancelledSnapshot: EncodeCancellation,
  validRunId: ValidateId
): Statements<RunRow> {
  if (!validRunId(runId))
    throw Object.assign(new Error('INVALID_RUN_ID'), { code: 'INVALID_RUN_ID' });
  const query: Effect = ['row', 'SELECT * FROM runs WHERE run_id=$1', runId];
  const row = (yield query) as RunRow | undefined;
  if (!row) throw Object.assign(new Error('UNKNOWN_RUN'), { code: 'UNKNOWN_RUN' });
  yield* cancelSessionRootEffects(row.root_id, cancelledSnapshot);
  const settled = (yield query) as RunRow | undefined;
  if (!settled) throw Object.assign(new Error('UNKNOWN_RUN'), { code: 'UNKNOWN_RUN' });
  return settled;
}

export function cancelSessionRootSync(
  db: SyncRows,
  rootId: string,
  cancelledSnapshot: EncodeCancellation
) {
  return runSessionEffectsSync(db, cancelSessionRootEffects(rootId, cancelledSnapshot));
}

export function cancelSessionRootAsync(
  transaction: AsyncTransaction,
  rootId: string,
  cancelledSnapshot: EncodeCancellation
) {
  return runSessionEffectsAsync(transaction, cancelSessionRootEffects(rootId, cancelledSnapshot));
}

export function cancelSessionRunSync(
  db: SyncRows,
  runId: string,
  cancelledSnapshot: EncodeCancellation,
  validRunId: ValidateId
) {
  return runSessionEffectsSync(db, cancelRunEffects(runId, cancelledSnapshot, validRunId));
}

// Executes only inside the existing Session owner's write transaction. The
// caller must validate the retained profile and the settled row before commit.
export function cancelSessionRunAsync(
  transaction: AsyncTransaction,
  runId: string,
  cancelledSnapshot: EncodeCancellation,
  validRunId: ValidateId
) {
  return runSessionEffectsAsync(
    transaction,
    cancelRunEffects(runId, cancelledSnapshot, validRunId)
  );
}

// Both adapters execute these effects under the original Session write lock.
// The owner supplies the existing checked checkpoint transformation.
function* cancelRootEffects(rootId, cancelledSnapshot) {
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
  yield* cancelRootEffects(row.root_id, cancelledSnapshot);
  const settled = yield query;
  if (!settled) throw Object.assign(new Error('UNKNOWN_RUN'), { code: 'UNKNOWN_RUN' });
  return settled;
}

function runSync(db, effects) {
  let result;
  for (let next = effects.next(); ; next = effects.next(result)) {
    if (next.done) return next.value;
    const [method, sql, ...params] = next.value;
    result = db[method](sql, ...params);
  }
}

async function runAsync(transaction, effects) {
  let result;
  for (let next = effects.next(); ; next = effects.next(result)) {
    if (next.done) return next.value;
    const [method, sql, ...params] = next.value;
    const response = await transaction.query(sql, params);
    result =
      method === 'row' ? response.rows[0] : method === 'rows' ? response.rows : response.rowCount;
  }
}

export function cancelSessionRootSync(db, rootId, cancelledSnapshot) {
  return runSync(db, cancelRootEffects(rootId, cancelledSnapshot));
}

export function cancelSessionRootAsync(transaction, rootId, cancelledSnapshot) {
  return runAsync(transaction, cancelRootEffects(rootId, cancelledSnapshot));
}

export function cancelSessionRunSync(db, runId, cancelledSnapshot, validRunId) {
  return runSync(db, cancelRunEffects(runId, cancelledSnapshot, validRunId));
}

// Executes only inside the existing Session owner's write transaction. The
// caller must validate the retained profile and the settled row before commit.
export function cancelSessionRunAsync(transaction, runId, cancelledSnapshot, validRunId) {
  return runAsync(transaction, cancelRunEffects(runId, cancelledSnapshot, validRunId));
}

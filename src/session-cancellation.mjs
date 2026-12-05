// Both adapters execute these effects under the original Session write lock.
// The owner supplies the existing checked checkpoint transformation.
function* cancelRootEffects(rootId, cancelledSnapshot) {
  const root = yield ['row', 'SELECT * FROM roots WHERE root_id=$1', rootId];
  if (!root) throw Object.assign(new Error('CORRUPT_ROOT'), { code: 'CORRUPT_ROOT' });
  if (root.status !== 'active') return;
  const active = yield ['rows', "SELECT * FROM runs WHERE root_id=$1 AND status='active'", rootId];
  for (const row of active) {
    yield ['change', "UPDATE runs SET snapshot=$1,status='cancelled',owner=NULL,lease_until=0 WHERE run_id=$2",
      cancelledSnapshot(row.snapshot), row.run_id];
  }
  yield ['change', "UPDATE roots SET status='cancelled' WHERE root_id=$1", rootId];
}

export function cancelSessionRootSync(db, rootId, cancelledSnapshot) {
  const effects = cancelRootEffects(rootId, cancelledSnapshot);
  let result;
  for (let next = effects.next(); !next.done; next = effects.next(result)) {
    const [method, sql, ...params] = next.value;
    result = db[method](sql, ...params);
  }
}

export async function cancelSessionRootAsync(transaction, rootId, cancelledSnapshot) {
  const effects = cancelRootEffects(rootId, cancelledSnapshot);
  let result;
  for (let next = effects.next(); !next.done; next = effects.next(result)) {
    const [method, sql, ...params] = next.value;
    const response = await transaction.query(sql, params);
    result = method === 'row' ? response.rows[0] : method === 'rows' ? response.rows : response.rowCount;
  }
}

// Interpret the same ordered Session statements over SQLite/synchronous PG or
// on one already-authorized async PostgreSQL transaction.
export function runSessionEffectsSync(db, effects) {
  let result;
  for (let next = effects.next(); ; next = effects.next(result)) {
    if (next.done) return next.value;
    const [method, sql, ...params] = next.value;
    result = db[method](sql, ...params);
  }
}

export async function runSessionEffectsAsync(transaction, effects) {
  let result;
  for (let next = effects.next(); ; next = effects.next(result)) {
    if (next.done) return next.value;
    const [method, sql, ...params] = next.value;
    const response = await transaction.query(sql, params);
    result =
      method === 'row' ? response.rows[0] : method === 'change' ? response.rowCount : response.rows;
  }
}

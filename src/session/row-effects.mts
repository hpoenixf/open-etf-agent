// Interpret the same ordered Session statements over SQLite/synchronous PG or
// on one already-authorized async PostgreSQL transaction.
type Row = Readonly<Record<string, unknown>>;
export type Effect =
  | [method: 'row', sql: string, ...params: unknown[]]
  | [method: 'rows', sql: string, ...params: unknown[]]
  | [method: 'scan', sql: string, ...params: unknown[]]
  | [method: 'change', sql: string, ...params: unknown[]];
export type EffectResult = Row | Iterable<Row> | number | bigint | null | undefined;
type Effects<T> = Pick<Generator<Effect, T, EffectResult>, 'next'>;

export interface SyncRows {
  row(sql: string, ...params: unknown[]): Row | undefined;
  rows(sql: string, ...params: unknown[]): Row[];
  scan(sql: string, ...params: unknown[]): Iterable<Row>;
  change(sql: string, ...params: unknown[]): number | bigint;
}

export interface AsyncTransaction {
  query(sql: string, params: unknown[]): Promise<{ rows: Row[]; rowCount: number | null }>;
}

export function runSessionEffectsSync<T>(db: SyncRows, effects: Effects<T>): T {
  let result: EffectResult;
  for (let next = effects.next(); ; next = effects.next(result)) {
    if (next.done) return next.value;
    const [method, sql, ...params] = next.value;
    result = db[method](sql, ...params);
  }
}

export async function runSessionEffectsAsync<T>(
  transaction: AsyncTransaction,
  effects: Effects<T>
): Promise<T> {
  let result: EffectResult;
  for (let next = effects.next(); ; next = effects.next(result)) {
    if (next.done) return next.value;
    const [method, sql, ...params] = next.value;
    const response = await transaction.query(sql, params);
    result =
      method === 'row' ? response.rows[0] : method === 'change' ? response.rowCount : response.rows;
  }
}

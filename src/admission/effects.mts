// Only this adapter knows how values from SQLite and PostgreSQL are fed
// back to the shared policy. A yielded step never opens a second transaction.
export type Statement = [
  method: 'hasTable' | 'row' | 'rows' | 'change' | 'exec',
  sql: string,
  ...params: unknown[]
];
export type Steps<T> = Generator<Statement, T, unknown>;
export function* readRow<Row>(sql: string, ...params: unknown[]): Steps<Row | undefined> {
  return (yield ['row', sql, ...params]) as Row | undefined;
}
export function* readRows<Row>(sql: string, ...params: unknown[]): Steps<Row[]> {
  return (yield ['rows', sql, ...params]) as Row[];
}
export function* readCount(sql: string): Steps<number> {
  const result = yield* readRow<{ n: number }>(sql);
  if (!result || !Number.isSafeInteger(result.n) || result.n < 0)
    throw Object.assign(new Error('ADMISSION_INVALID_COUNT'), { code: 'ADMISSION_INVALID_COUNT' });
  return result.n;
}

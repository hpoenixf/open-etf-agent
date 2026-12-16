import { createHash } from 'node:crypto';

export interface PostgresOwner {
  readonly workspace: string;
  readonly namespace: string;
}
export interface PostgresBinding extends PostgresOwner {
  readonly connectionString: string;
}
export type PostgresOwnerKind = 'session' | 'admission';

export const POSTGRES_SCOPE_LOCK = 'SELECT pg_advisory_xact_lock($1::bigint)';

export const validPostgresScopeName = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  Buffer.byteLength(value) <= 512 &&
  !/[\u0000-\u001f]/.test(value);

// Persisted owner identity. Native transactions must use the original scope
// and lock key so a cold process reopens existing data without migration.
export const postgresOwnerScope = (
  binding: PostgresOwner,
  kind:
    | PostgresOwnerKind
    | 'conversation-turn-order'
    | 'daily-watch'
    | 'jaeger-receipts'
    | 'research-follow-ups'
) =>
  createHash('sha256')
    .update(JSON.stringify([binding.workspace, kind, binding.namespace]))
    .digest('hex');

export const postgresScopeLockKey = (scope: string) =>
  Buffer.from(scope.slice(0, 16), 'hex').readBigInt64BE().toString();

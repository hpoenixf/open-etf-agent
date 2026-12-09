import { createHash } from 'node:crypto';

export const POSTGRES_SCOPE_LOCK = 'SELECT pg_advisory_xact_lock($1::bigint)';

export const validPostgresScopeName = (value) =>
  typeof value === 'string' &&
  value.length > 0 &&
  Buffer.byteLength(value) <= 512 &&
  !/[\u0000-\u001f]/.test(value);

// Persisted owner identity. The synchronous and asynchronous adapters must
// continue to use the same scope and lock key while both are deployed.
export const postgresOwnerScope = (binding, kind) =>
  createHash('sha256')
    .update(JSON.stringify([binding.workspace, kind, binding.namespace]))
    .digest('hex');

export const postgresScopeLockKey = (scope) =>
  Buffer.from(scope.slice(0, 16), 'hex').readBigInt64BE().toString();

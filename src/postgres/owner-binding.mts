import { createHash } from 'node:crypto';
import type { PostgresBinding } from './owner-scope.mts';

// Shared identity only. It never opens a SQL connection or driver.
const sessionBindings = new WeakMap<object, string>();
const fail = (code: string): never => {
  throw Object.assign(new Error(code), { code });
};
function workspaceIdentity(binding: PostgresBinding) {
  return createHash('sha256')
    .update(JSON.stringify([binding.connectionString, binding.workspace]))
    .digest('hex');
}

export function bindPostgresSession<T extends object>(session: T, binding?: PostgresBinding): T {
  if (binding !== undefined) sessionBindings.set(session, workspaceIdentity(binding));
  return session;
}

export function assertAdmissionWorkspace(session: object, binding?: PostgresBinding): void {
  if (
    sessionBindings.get(session) !==
    (binding === undefined ? undefined : workspaceIdentity(binding))
  )
    fail('POSTGRES_SCOPE_MISMATCH');
}

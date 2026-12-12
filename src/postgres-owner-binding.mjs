import { createHash } from 'node:crypto';

// Shared identity only. It never opens a SQL connection or driver.
const sessionBindings = new WeakMap();
const fail = (code) => {
  throw Object.assign(new Error(code), { code });
};
function workspaceIdentity(binding) {
  if (binding === undefined) return undefined;
  return createHash('sha256')
    .update(JSON.stringify([binding.connectionString, binding.workspace]))
    .digest('hex');
}

export function bindPostgresSession(session, binding) {
  if (binding !== undefined) sessionBindings.set(session, workspaceIdentity(binding));
  return session;
}

export function assertAdmissionWorkspace(session, binding) {
  if (sessionBindings.get(session) !== workspaceIdentity(binding)) fail('POSTGRES_SCOPE_MISMATCH');
}

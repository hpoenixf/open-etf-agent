import type { PostgresBinding } from './owner-scope.mts';

export type RuntimeSettings = Readonly<Record<string, string | undefined>>;

export function runtimeStoreSelection(env: RuntimeSettings) {
  return {
    store: env.OPEN_ETF_AGENT_RUNTIME_STORE,
    databaseUrl: env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL
  };
}

// A deployment process has declared storage as soon as either setting is
// present. A missing or malformed setting must not fall back to local files.
// Offline tools with neither setting can still explicitly open local fixtures.
export function requireDeclaredPostgresBinding(
  binding: PostgresBinding | undefined,
  env: RuntimeSettings = process.env
) {
  if (binding !== undefined) return;
  const { store, databaseUrl } = runtimeStoreSelection(env);
  if (store !== undefined || databaseUrl !== undefined) {
    const code = 'POSTGRES_OWNER_BINDING_REQUIRED';
    throw Object.assign(new Error(code), { code });
  }
}

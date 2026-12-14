import type { ProjectRecord } from './contracts.mts';
import { runtimeStoreSelection, type RuntimeSettings } from '../postgres/runtime-selection.mts';

type PersistenceRecord = Pick<ProjectRecord, 'schemaVersion' | 'projectId' | 'persistence'>;
const PG_PROFILE = 'postgres@1';

function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}

// A connection string is process configuration. Only the profile and the
// project's existing UUID belong in the immutable Project record.
function configuredProfile(env: RuntimeSettings): typeof PG_PROFILE | undefined {
  const { store } = runtimeStoreSelection(env);
  if (store === undefined) return undefined;
  if (store !== 'postgres') fail('PROJECT_PERSISTENCE_CONFIG_INVALID');
  return PG_PROFILE;
}

export function newProjectPersistence(env: RuntimeSettings = process.env) {
  const profile = configuredProfile(env);
  if (!profile && runtimeStoreSelection(env).databaseUrl !== undefined) {
    fail('PROJECT_PERSISTENCE_CONFIG_INVALID');
  }
  return profile;
}

function requiredRuntimeUrl(env: RuntimeSettings) {
  const { databaseUrl: connectionString } = runtimeStoreSelection(env);
  if (!connectionString) fail('PROJECT_POSTGRES_URL_REQUIRED');
  let protocol;
  try {
    protocol = new URL(connectionString).protocol;
  } catch {}
  if (protocol !== 'postgres:' && protocol !== 'postgresql:') {
    fail('PROJECT_POSTGRES_URL_INVALID');
  }
  return connectionString;
}

// Trusted process configuration, deliberately separate from GUI provider settings.
export function configuredProjectPostgresUrl(env: RuntimeSettings = process.env) {
  return newProjectPersistence(env) ? requiredRuntimeUrl(env) : undefined;
}

export function projectPostgres(record: PersistenceRecord, env: RuntimeSettings = process.env) {
  const required = configuredProfile(env);
  if (record.persistence === undefined) {
    if (required || runtimeStoreSelection(env).databaseUrl !== undefined) {
      fail('PROJECT_POSTGRES_FRESH_WORKSPACE_REQUIRED');
    }
    return undefined;
  }
  if (
    record.persistence !== PG_PROFILE ||
    record.schemaVersion !== 'research-project-record@2' ||
    typeof record.projectId !== 'string' ||
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(record.projectId)
  ) {
    fail('PROJECT_PERSISTENCE_BINDING_INVALID');
  }
  return { connectionString: requiredRuntimeUrl(env), workspace: record.projectId };
}

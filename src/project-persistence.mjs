const PG_PROFILE = 'postgres@1';

function fail(code) {
  throw Object.assign(new Error(code), { code });
}

// A connection string is process configuration. Only the profile and the
// project's existing UUID belong in the immutable Project record.
function configuredProfile(env) {
  const store = env.OPEN_ETF_AGENT_RUNTIME_STORE;
  if (store === undefined) {
    if (env.NODE_ENV === 'production') return PG_PROFILE;
    return undefined;
  }
  if (store !== 'postgres') fail('PROJECT_PERSISTENCE_CONFIG_INVALID');
  return PG_PROFILE;
}

export function localDatabaseAllowed(env) {
  return !configuredProfile(env) && env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL === undefined;
}

export function newProjectPersistence(env = process.env) {
  const profile = configuredProfile(env);
  if (env.NODE_ENV === 'production' && !env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL)
    fail('PROJECT_POSTGRES_URL_REQUIRED');
  if (!profile && env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL !== undefined) {
    fail('PROJECT_PERSISTENCE_CONFIG_INVALID');
  }
  return profile;
}

export function projectPostgres(record, env = process.env) {
  const local = localDatabaseAllowed(env);
  if (record.persistence === undefined) {
    if (!local) {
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
  const connectionString = env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL;
  if (!connectionString) fail('PROJECT_POSTGRES_URL_REQUIRED');
  let protocol;
  try {
    protocol = new URL(connectionString).protocol;
  } catch {}
  if (protocol !== 'postgres:' && protocol !== 'postgresql:') {
    fail('PROJECT_POSTGRES_URL_INVALID');
  }
  return { connectionString, workspace: record.projectId };
}

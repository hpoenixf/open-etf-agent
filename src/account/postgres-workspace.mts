import { createFamilyReview } from '../household/family-review.mts';
import { join } from 'node:path';
import { createLocalGuiWorkspace } from '../gui-host/server.mts';
import { configuredProjectPostgresUrl } from '../research-project/persistence.mts';
import { safeDirectory } from '../storage/files.mts';
import { fail, privateRead } from './auth-engine.mts';
import { openPostgresBetterAuth, type PostgresAccountDatabaseOptions } from './postgres.mts';
import {
  accountProjectBasename,
  canonicalAccountOrigin,
  MAX_ACCOUNT_WORKSPACES,
  startAccountSite,
  type AccountWorkspace
} from './site.mts';

type Owner = Readonly<{ subject: string; projectId: string }>;
interface PostgresAccountSiteOptions extends PostgresAccountDatabaseOptions {
  readonly projectRoot: string;
  readonly port: number;
  readonly owners: readonly Owner[];
}
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function parse(value: unknown): PostgresAccountSiteOptions {
  if (
    !isObject(value) ||
    Object.keys(value).sort().join(',') !==
      'databaseUrlFile,origin,owners,port,projectRoot,secretFile,storeId' ||
    typeof value.origin !== 'string' ||
    typeof value.projectRoot !== 'string' ||
    typeof value.secretFile !== 'string' ||
    typeof value.databaseUrlFile !== 'string' ||
    typeof value.storeId !== 'string' ||
    !uuid.test(value.storeId) ||
    typeof value.port !== 'number' ||
    !Number.isInteger(value.port) ||
    value.port < 0 ||
    value.port > 65535 ||
    !Array.isArray(value.owners) ||
    value.owners.length < 1 ||
    value.owners.length > MAX_ACCOUNT_WORKSPACES
  )
    fail('ACCOUNT_PG_SITE_CONFIG');
  const owners: Owner[] = [];
  const subjects = new Set<string>(),
    ids = new Set<string>();
  for (const owner of value.owners) {
    if (
      !isObject(owner) ||
      Object.keys(owner).sort().join(',') !== 'projectId,subject' ||
      typeof owner.subject !== 'string' ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(owner.subject) ||
      typeof owner.projectId !== 'string' ||
      !uuid.test(owner.projectId) ||
      subjects.has(owner.subject) ||
      ids.has(owner.projectId)
    )
      fail('ACCOUNT_PG_SITE_CONFIG');
    subjects.add(owner.subject);
    ids.add(owner.projectId);
    owners.push({ subject: owner.subject, projectId: owner.projectId });
  }
  return {
    origin: value.origin,
    projectRoot: value.projectRoot,
    secretFile: value.secretFile,
    databaseUrlFile: value.databaseUrlFile,
    storeId: value.storeId,
    port: value.port,
    owners
  };
}

export async function readPostgresAccountSiteConfig(
  path: string
): Promise<PostgresAccountSiteOptions> {
  try {
    return parse(JSON.parse(await privateRead(path, 8192)));
  } catch {
    fail('ACCOUNT_PG_SITE_CONFIG');
  }
}

// The existing subject slug is still the only path. An operator additionally
// pins the original Workspace UUID; neither public login/session/request input
// nor a newly opened empty database can mint or change the mapping.
export async function startPostgresAccountSite(input: PostgresAccountSiteOptions) {
  const config = parse(input);
  canonicalAccountOrigin(config.origin);
  const connectionString = configuredProjectPostgresUrl();
  if (!connectionString) fail('ACCOUNT_PG_RUNTIME_REQUIRED');
  const auth = await openPostgresBetterAuth(
    config,
    config.owners.map(({ subject }) => subject)
  );
  const workspaces = new Map<string, AccountWorkspace>();
  try {
    const root = await safeDirectory(config.projectRoot);
    for (const { subject, projectId } of config.owners) {
      const key = accountProjectBasename(subject);
      const mounted = await createLocalGuiWorkspace({
        projectDir: join(root, key),
        expectedExistingProjectId: projectId,
        origin: config.origin,
        env: Object.freeze({}),
        processRole: 'web'
      });
      workspaces.set(key, mounted);
    }
    const site = await startAccountSite({
      origin: config.origin,
      port: config.port,
      auth,
      preparedWorkspaces: workspaces,
      familyReview: createFamilyReview(
        config.owners.map(({ subject, projectId }) => ({
          projectDir: join(root, accountProjectBasename(subject)),
          projectId,
          connectionString
        }))
      )
    });
    let closing: Promise<void> | undefined;
    return Object.freeze({
      port: site.port,
      origin: site.origin,
      close() {
        return (closing ??= site.close().finally(() => auth.close()));
      }
    });
  } catch (error) {
    await Promise.allSettled([...workspaces.values()].map((w) => w.close()));
    await auth.close().catch(() => {});
    throw error;
  }
}

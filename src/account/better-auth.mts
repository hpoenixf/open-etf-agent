import { DatabaseSync } from 'node:sqlite';
import { lstat, open } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { canonicalAccountOrigin, type AccountAuth } from './site.mts';
import {
  accountModules,
  accountSettings,
  fail,
  privateRead,
  readAccountSecret
} from './auth-engine.mts';
import { ensureSafeDirectory, safeDirectory } from '../storage-files.mjs';

export interface AccountDatabaseOptions {
  origin: string;
  secretFile: string;
  stateDir: string;
}
export interface ProvisionOptions extends AccountDatabaseOptions {
  name: string;
  email: string;
  passwordFile: string;
}
interface EngineOptions extends AccountDatabaseOptions {
  initialize?: boolean;
  allowOfflineSignup?: boolean;
}

async function privateDatabase(root: string, { initialize }: { initialize: boolean }) {
  if (typeof root !== 'string' || !isAbsolute(root)) fail('ACCOUNT_DATABASE_PATH');
  if (initialize) await ensureSafeDirectory(root);
  await safeDirectory(root);
  const rootMode = (await lstat(root)).mode;
  if ((rootMode & 0o077) !== 0) fail('ACCOUNT_DATABASE_PATH');
  const filename = join(root, 'accounts.sqlite');
  if (initialize) {
    try {
      const owned = await open(filename, 'wx', 0o600);
      await owned.close();
    } catch (e) {
      if (!e || typeof e !== 'object' || !('code' in e) || e.code !== 'EEXIST') throw e;
    }
  }
  const stat = await lstat(filename);
  if (!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.nlink !== 1)
    fail('ACCOUNT_DATABASE_PATH');
  return new DatabaseSync(filename, { enableForeignKeyConstraints: true });
}
async function engine({
  origin,
  secretFile,
  stateDir,
  initialize = false,
  allowOfflineSignup = false
}: EngineOptions) {
  const canonical = canonicalAccountOrigin(origin);
  const secret = await readAccountSecret(secretFile);
  const { betterAuth, getMigrations } = await accountModules();
  const database = await privateDatabase(stateDir, { initialize });
  try {
    database.exec('PRAGMA busy_timeout=5000');
    const options = accountSettings(canonical, secret, database, allowOfflineSignup);
    const migration = await getMigrations(options);
    if (initialize) await migration.runMigrations();
    else if (
      migration.toBeCreated.length ||
      migration.toBeAdded.length ||
      migration.toBeAddedIndexes.length
    )
      fail('ACCOUNT_MIGRATION_REQUIRED');
    const auth = betterAuth(options);
    return { auth, database, canonical };
  } catch (e) {
    database.close();
    throw e;
  }
}
// Service never enables sign-up, automigrates, or opens raw DB tools over HTTP.
export async function openBetterAuth(
  options: AccountDatabaseOptions
): Promise<AccountAuth & { close(): void }> {
  const { auth, database } = await engine({
    ...options,
    initialize: false,
    allowOfflineSignup: false
  });
  return {
    handler: (request) => auth.handler(request),
    getSession: (headers) => auth.api.getSession({ headers }),
    close: () => database.close()
  };
}
// Deliberately separate offline-only operator process. Do not run a public
// listener on the account DB before the database and explicit users are staged.
export async function prepareAccountDatabase(options: AccountDatabaseOptions) {
  const { database } = await engine({ ...options, initialize: true, allowOfflineSignup: false });
  database.close();
}
export async function provisionOfflineAccount(
  options: ProvisionOptions
): Promise<{ subject: string }> {
  const { name, email } = options ?? {};
  const password = (await privateRead(options?.passwordFile, 512)).replace(/\r?\n$/, '');
  if (
    typeof name !== 'string' ||
    !name.trim() ||
    name.length > 128 ||
    typeof email !== 'string' ||
    email.length > 254 ||
    !password ||
    password.length < 14 ||
    password.length > 128
  )
    fail('ACCOUNT_PROVISION_INVALID');
  const { auth, database, canonical } = await engine({
    ...options,
    initialize: false,
    allowOfflineSignup: true
  });
  try {
    const normalized = email.trim().toLowerCase();
    const subjectAtEmail = database.prepare('SELECT id FROM user WHERE email = ?');
    if (subjectAtEmail.get(normalized)) fail('ACCOUNT_EMAIL_EXISTS');
    const result = await auth.api.signUpEmail({
      body: { name, email: normalized, password },
      headers: new Headers({ origin: canonical.origin })
    });
    // With autoSignIn:false upstream intentionally returns opaque synthetic
    // success for duplicates. Never use a returned subject absent on disk.
    const persisted = subjectAtEmail.get(normalized);
    if (!result?.user?.id || persisted?.id !== result.user.id) fail('ACCOUNT_PROVISION_FAILED');
    return { subject: persisted.id };
  } finally {
    database.close();
  }
}

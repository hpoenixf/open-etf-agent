import { constants } from 'node:fs';
import { open, readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Pool } from 'pg';
import type { AccountSession } from './site.mts';

type BetterAuthOptions = ReturnType<typeof accountSettings>;
type BetterAuthApi = {
  handler(request: Request): Promise<Response>;
  api: {
    getSession(input: { headers: Headers }): Promise<AccountSession | null>;
    signUpEmail(input: {
      body: { name: string; email: string; password: string };
      headers: Headers;
    }): Promise<AccountSession>;
  };
};
interface Migration {
  toBeCreated: readonly unknown[];
  toBeAdded: readonly unknown[];
  toBeAddedIndexes: readonly unknown[];
  runMigrations(): Promise<void>;
  compileMigrations(): Promise<string>;
  readonly unsafeChanges?: readonly unknown[];
  readonly schemaProblems?: readonly unknown[];
}

// The optional locked adapter is installed separately from the default runtime.
// Bind only the methods used here; its implementation is not a compiler dependency.
interface BetterAuthModule {
  betterAuth(options: BetterAuthOptions): BetterAuthApi;
}
interface MigrationModule {
  getMigrations(options: BetterAuthOptions): Promise<Migration>;
}
function hasAuthFactory(value: unknown): value is BetterAuthModule {
  return (
    !!value &&
    typeof value === 'object' &&
    'betterAuth' in value &&
    typeof value.betterAuth === 'function'
  );
}
function hasMigrationFactory(value: unknown): value is MigrationModule {
  return (
    !!value &&
    typeof value === 'object' &&
    'getMigrations' in value &&
    typeof value.getMigrations === 'function'
  );
}
export function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
const matchesSecret = (value: unknown) =>
  typeof value === 'string' &&
  /^[A-Za-z0-9_-]{43}$/.test(value) &&
  Buffer.from(value, 'base64url').length === 32 &&
  Buffer.from(value, 'base64url').toString('base64url') === value;
export async function privateRead(path: string, max: number) {
  if (typeof path !== 'string' || !isAbsolute(path)) fail('ACCOUNT_PRIVATE_ABSOLUTE_PATH_REQUIRED');
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.size > max)
      fail('ACCOUNT_PRIVATE_FILE_REQUIRED');
    const data = await file.readFile();
    if (data.length > max) fail('ACCOUNT_PRIVATE_INPUT_LIMIT');
    return new TextDecoder('utf-8', { fatal: true }).decode(data);
  } finally {
    await file.close();
  }
}
export function accountSettings(
  canonical: URL,
  secret: string,
  database: DatabaseSync | Pool,
  allowOfflineSignup: boolean
) {
  return {
    baseURL: canonical.origin,
    basePath: '/api/auth',
    secret,
    database,
    trustedOrigins: [canonical.origin],
    emailAndPassword: {
      enabled: true,
      disableSignUp: !allowOfflineSignup,
      autoSignIn: false,
      minPasswordLength: 14,
      maxPasswordLength: 128
    },
    session: {
      expiresIn: 8 * 60 * 60,
      disableSessionRefresh: true,
      cookieCache: { enabled: false }
    },
    account: { accountLinking: { enabled: false } },
    rateLimit: {
      enabled: true,
      window: 60,
      max: 12,
      storage: 'database',
      customRules: { '/sign-out': false }
    },
    advanced: {
      ipAddress: { ipAddressHeaders: ['x-open-account-ip'] },
      useSecureCookies: true,
      cookiePrefix: 'open-etf-account',
      defaultCookieAttributes: { httpOnly: true, sameSite: 'strict', secure: true, path: '/' }
    },
    logger: { disabled: true },
    telemetry: { enabled: false }
  } as const;
}
export async function readAccountSecret(secretFile: string) {
  const secret = (await privateRead(secretFile, 128)).trim();
  if (!matchesSecret(secret)) fail('ACCOUNT_SECRET_INVALID');
  return secret;
}

export async function accountModules() {
  let packageInfo: unknown;
  try {
    const entry = import.meta.resolve('better-auth');
    packageInfo = JSON.parse(await readFile(new URL('../package.json', entry), 'utf8'));
  } catch {
    fail('ACCOUNT_DEPENDENCY_UNAVAILABLE');
  }
  if (
    !packageInfo ||
    typeof packageInfo !== 'object' ||
    !('name' in packageInfo) ||
    packageInfo.name !== 'better-auth' ||
    !('version' in packageInfo) ||
    packageInfo.version !== '1.7.27'
  )
    fail('ACCOUNT_DEPENDENCY_VERSION');
  const adapterEntry = 'better-auth',
    migrationEntry = 'better-auth/db/migration';
  let adapter: unknown, migrations: unknown;
  try {
    adapter = await import(adapterEntry);
    migrations = await import(migrationEntry);
  } catch {
    fail('ACCOUNT_DEPENDENCY_UNAVAILABLE');
  }
  if (!hasAuthFactory(adapter) || !hasMigrationFactory(migrations))
    fail('ACCOUNT_DEPENDENCY_UNAVAILABLE');
  return { betterAuth: adapter.betterAuth, getMigrations: migrations.getMigrations };
}

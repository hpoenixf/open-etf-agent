import { resolve } from 'node:path';
import { fail, privateRead } from './auth-engine.mts';
import { accountProjectBasename } from './site.mts';
import { preparePostgresAccountDatabase, provisionPostgresOfflineAccount } from './postgres.mts';
import { readPostgresAccountSiteConfig, startPostgresAccountSite } from './postgres-workspace.mts';

function hasStrings<K extends string>(
  value: unknown,
  keys: readonly K[]
): value is Record<K, string> {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    keys.every((key) => Object.hasOwn(value, key) && typeof Reflect.get(value, key) === 'string')
  );
}

async function privateConfig(path: string) {
  try {
    return JSON.parse(await privateRead(path, 8192)) as unknown;
  } catch {
    fail('ACCOUNT_PG_CLI_CONFIG');
  }
}

const [action, flag, path, ...extra] = process.argv.slice(2);
let app: Awaited<ReturnType<typeof startPostgresAccountSite>> | undefined;
let stop: (() => void) | undefined;
try {
  if (
    !['serve', 'migrate', 'provision'].includes(action) ||
    flag !== '--config' ||
    !path ||
    extra.length
  )
    fail('ACCOUNT_PG_CLI_USAGE');
  const configPath = resolve(path);
  if (action === 'serve') {
    app = await startPostgresAccountSite(await readPostgresAccountSiteConfig(configPath));
    process.stdout.write(
      JSON.stringify({
        origin: app.origin,
        loopbackPort: app.port,
        mode: 'postgres-fixture-accounts'
      }) + '\n'
    );
    await new Promise<void>((res) => {
      stop = res;
      process.once('SIGTERM', stop);
      process.once('SIGINT', stop);
    });
  } else {
    const config = await privateConfig(configPath);
    const common = ['origin', 'secretFile', 'databaseUrlFile', 'storeId'] as const;
    const enrollment = ['name', 'email', 'passwordFile'] as const;
    const expected = action === 'provision' ? [...common, ...enrollment] : [...common];
    if (
      !hasStrings(config, common) ||
      Object.keys(config).sort().join(',') !== expected.sort().join(',')
    )
      fail('ACCOUNT_PG_CLI_CONFIG');
    if (action === 'migrate') {
      // Explicit new empty schema preparation only. The server never calls this.
      await preparePostgresAccountDatabase(config);
      process.stdout.write('Account database prepared.\n');
    } else {
      if (!hasStrings(config, enrollment)) fail('ACCOUNT_PG_CLI_CONFIG');
      const { subject } = await provisionPostgresOfflineAccount(config);
      process.stdout.write(
        JSON.stringify({ subject, projectBasename: accountProjectBasename(subject) }) + '\n'
      );
    }
  }
} catch (error) {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  const publicCode =
    typeof code === 'string' && /^(?:ACCOUNT|GUI|POSTGRES|PROJECT)_[A-Z_]{3,64}$/.test(code)
      ? code
      : error instanceof Error && error.message === 'GUI_EXISTING_PROJECT_BINDING'
        ? error.message
        : 'ACCOUNT_PG_SITE_UNAVAILABLE';
  process.stderr.write(publicCode + '\n');
  process.exitCode = 1;
} finally {
  if (stop) {
    process.removeListener('SIGTERM', stop);
    process.removeListener('SIGINT', stop);
  }
  try {
    await app?.close();
  } catch {
    process.stderr.write('ACCOUNT_PG_SITE_CLOSE_FAILED\n');
    process.exitCode = 1;
  }
}

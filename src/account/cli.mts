import { resolve } from 'node:path';
import { readProjectJson } from '../research-project.mjs';
import { accountProjectBasename, startAccountSite } from './site.mts';
import { openBetterAuth, prepareAccountDatabase, provisionOfflineAccount } from './better-auth.mts';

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
let app: Awaited<ReturnType<typeof startAccountSite>> | undefined;
let auth: Awaited<ReturnType<typeof openBetterAuth>> | undefined;
let stop: (() => void) | undefined;
try {
  const [action, flag, path, ...extra] = process.argv.slice(2);
  if (
    !['serve', 'migrate', 'provision'].includes(action) ||
    flag !== '--config' ||
    !path ||
    extra.length
  )
    throw new Error('ACCOUNT_CLI_USAGE');
  const config: unknown = await readProjectJson(resolve(path), 8192);
  const common = ['origin', 'secretFile', 'stateDir'] as const;
  const keys =
    action === 'serve'
      ? [...common, 'projectRoot', 'port']
      : action === 'provision'
        ? [...common, 'name', 'email', 'passwordFile']
        : [...common];
  if (!hasStrings(config, common) || Object.keys(config).sort().join() !== keys.sort().join())
    throw new Error('ACCOUNT_CLI_CONFIG');
  if (action === 'migrate') {
    await prepareAccountDatabase(config);
    process.stdout.write('Account database prepared.\n');
  } else if (action === 'provision') {
    if (!hasStrings(config, ['name', 'email', 'passwordFile']))
      throw new Error('ACCOUNT_CLI_CONFIG');
    const { subject } = await provisionOfflineAccount(config);
    process.stdout.write(
      JSON.stringify({ projectBasename: accountProjectBasename(subject) }) + '\n'
    );
  } else {
    if (
      !hasStrings(config, ['projectRoot']) ||
      !('port' in config) ||
      typeof config.port !== 'number' ||
      ![config.projectRoot, config.stateDir].every(
        (p) => typeof p === 'string' && p !== '/' && resolve(p) === p
      ) ||
      config.stateDir === config.projectRoot ||
      config.stateDir.startsWith(config.projectRoot + '/') ||
      config.projectRoot.startsWith(config.stateDir + '/')
    )
      throw new Error('ACCOUNT_CLI_CONFIG');
    auth = await openBetterAuth(config);
    app = await startAccountSite({
      origin: config.origin,
      projectRoot: config.projectRoot,
      port: config.port,
      auth
    });
    process.stdout.write(
      JSON.stringify({ origin: app.origin, loopbackPort: app.port, mode: 'fixture-accounts' }) +
        '\n'
    );
    await new Promise<void>((resolve) => {
      stop = resolve;
      process.once('SIGTERM', stop);
      process.once('SIGINT', stop);
    });
  }
} catch (e) {
  const code = e && typeof e === 'object' && 'code' in e ? e.code : undefined;
  const message = e instanceof Error ? e.message : '';
  const safe =
    typeof code === 'string' && /^ACCOUNT_[A-Z_]{3,64}$/.test(code)
      ? code
      : ['ACCOUNT_CLI_USAGE', 'ACCOUNT_CLI_CONFIG'].includes(message)
        ? message
        : 'ACCOUNT_OPERATION_FAILED';
  process.stderr.write(safe + '\n');
  process.exitCode = 1;
} finally {
  if (stop) {
    process.removeListener('SIGTERM', stop);
    process.removeListener('SIGINT', stop);
  }
  try {
    await app?.close();
  } finally {
    auth?.close();
  }
}

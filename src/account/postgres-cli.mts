import { resolve } from 'node:path';
import { readPostgresAccountSiteConfig, startPostgresAccountSite } from './postgres-workspace.mts';

const [action, flag, path, ...extra] = process.argv.slice(2);
let app: Awaited<ReturnType<typeof startPostgresAccountSite>> | undefined;
let stop: (() => void) | undefined;
try {
  if (action !== 'serve' || flag !== '--config' || !path || extra.length)
    throw Object.assign(new Error('ACCOUNT_PG_CLI_USAGE'), { code: 'ACCOUNT_PG_CLI_USAGE' });
  app = await startPostgresAccountSite(await readPostgresAccountSiteConfig(resolve(path)));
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

import { resolve } from 'node:path';
import { disabledWorkerReason, startLocalGui, startLocalScheduledWorker } from './server.mts';
import { readProjectJson } from '../research-project/project.mts';
import { configuredProjectPostgresUrl } from '../research-project/persistence.mts';

type Host =
  Awaited<ReturnType<typeof startLocalGui>> | Awaited<ReturnType<typeof startLocalScheduledWorker>>;
let gui: Host | undefined;
try {
  const args = process.argv.slice(2),
    options = new Map<string, string>();
  if (args.length % 2 !== 0) throw new Error('INVALID_OPTIONS');
  for (let i = 0; i < args.length; i += 2) {
    const [flag, value] = args.slice(i, i + 2);
    if (
      !['--project', '--port', '--live-config', '--role'].includes(flag) ||
      options.has(flag) ||
      !value ||
      value.startsWith('--')
    )
      throw new Error('INVALID_OPTIONS');
    options.set(flag, value);
  }
  // A zero-argument first visit is a loopback, offline project under the current directory.
  // Live configuration and specialized worker roles still require an explicit project.
  if (args.length === 0) options.set('--project', './research-example');
  const project = options.get('--project');
  const port = options.get('--port');
  const settings = options.get('--live-config');
  if (!project || (port !== undefined && !/^\d+$/.test(port))) throw new Error('INVALID_OPTIONS');
  const role = options.get('--role') ?? 'combined';
  if (role !== 'combined' && role !== 'web' && role !== 'scheduled-worker')
    throw new Error('INVALID_OPTIONS');
  if (role === 'scheduled-worker' && options.has('--port')) throw new Error('INVALID_OPTIONS');
  if (!configuredProjectPostgresUrl())
    throw Object.assign(new Error('WORKSPACE_POSTGRES_REQUIRED'), {
      code: 'WORKSPACE_POSTGRES_REQUIRED'
    });
  if (
    settings &&
    process.env.ETF_LANGFUSE_ENABLED === '1' &&
    process.env.ETF_LANGFUSE_PROFILE === 'jaeger' &&
    process.env.ETF_JAEGER_RECEIPT_STORE !== 'postgres'
  )
    throw Object.assign(new Error('WORKSPACE_JAEGER_POSTGRES_REQUIRED'), {
      code: 'WORKSPACE_JAEGER_POSTGRES_REQUIRED'
    });
  const liveConfig = settings ? await readProjectJson(settings, 16384) : undefined;
  const projectDir = resolve(project);
  gui =
    role === 'scheduled-worker'
      ? await startLocalScheduledWorker({ projectDir, liveConfig })
      : await startLocalGui({
          projectDir,
          port: Number(port ?? 0),
          liveConfig,
          processRole: role
        });
  process.stdout.write(
    JSON.stringify({
      ...('origin' in gui && gui.origin ? { origin: gui.origin } : {}),
      mode: gui.mode,
      ...(role !== 'combined' ? { role } : {}),
      providerCalls: 0
    }) + '\n'
  );
  const { promise: shutdown, resolve: onSignal } = Promise.withResolvers<void>();
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    const result = await Promise.race([
      shutdown,
      ...(gui.leadershipLost ? [gui.leadershipLost.then(() => 'lost')] : [])
    ]);
    if (result === 'lost') {
      // The old session cannot recover its advisory lock. Let the service
      // supervisor start a new process; do not resume with stale leadership.
      process.stderr.write('SCHEDULED_WORKER_LEADERSHIP_LOST\n');
      process.exitCode = 1;
    }
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }
} catch (e) {
  const code =
    e &&
    typeof e === 'object' &&
    'code' in e &&
    typeof e.code === 'string' &&
    /^[A-Z][A-Z0-9_]{1,80}$/.test(e.code)
      ? e.code
      : disabledWorkerReason(e);
  process.stderr.write(
    'GUI_START_FAILED: ' +
      (code ??
        'Usage: npm run workspace -- --project DIR [--port N] [--live-config FILE] [--role combined|web|scheduled-worker]') +
      (code === 'WORKSPACE_POSTGRES_REQUIRED'
        ? ' (set OPEN_ETF_AGENT_RUNTIME_STORE=postgres and OPEN_ETF_AGENT_RUNTIME_DATABASE_URL)'
        : '') +
      '\n'
  );
  process.exitCode = 1;
} finally {
  await gui?.close();
}

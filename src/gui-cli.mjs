import { resolve } from 'node:path';
import { startLocalGui, startLocalScheduledWorker } from './gui-server.mjs';
import { readProjectJson } from './research-project.mjs';

let gui;
try {
  const args = process.argv.slice(2),
    options = new Map();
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
  if (!options.has('--project') || (options.has('--port') && !/^\d+$/.test(options.get('--port'))))
    throw new Error('INVALID_OPTIONS');
  const liveConfig = options.has('--live-config')
    ? await readProjectJson(options.get('--live-config'), 16384)
    : undefined;
  const role = options.get('--role') ?? 'combined';
  if (!['combined', 'web', 'scheduled-worker'].includes(role)) throw new Error('INVALID_OPTIONS');
  if (role === 'scheduled-worker' && options.has('--port')) throw new Error('INVALID_OPTIONS');
  const projectDir = resolve(options.get('--project'));
  gui =
    role === 'scheduled-worker'
      ? await startLocalScheduledWorker({ projectDir, liveConfig })
      : await startLocalGui({
          projectDir,
          port: options.has('--port') ? Number(options.get('--port')) : 0,
          liveConfig,
          processRole: role
        });
  process.stdout.write(
    JSON.stringify({
      ...(gui.origin ? { origin: gui.origin } : {}),
      mode: gui.mode,
      ...(role !== 'combined' ? { role } : {}),
      providerCalls: 0
    }) + '\n'
  );
  const { promise: shutdown, resolve: onSignal } = Promise.withResolvers();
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
  const code = typeof e?.code === 'string' && /^[A-Z][A-Z0-9_]{1,80}$/.test(e.code) ? e.code : null;
  process.stderr.write(
    'GUI_START_FAILED: ' +
      (code ??
        'Usage: npm run gui -- --project DIR [--port N] [--live-config FILE] [--role combined|web|scheduled-worker]') +
      '\n'
  );
  process.exitCode = 1;
} finally {
  await gui?.close();
}

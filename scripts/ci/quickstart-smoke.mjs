import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

const artifact = process.argv[2];
const root = realpathSync(artifact ?? process.cwd());
const sources = join(root, artifact ? 'dist/src' : 'src');
const home = mkdtempSync(join(root, '.quickstart-'));
const env = { PATH: process.env.PATH, HOME: home, LANG: 'C' };
const run = (file, args) =>
  execFileSync(file, args, { cwd: root, env, encoding: 'utf8', timeout: 20_000 });
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const load = (name) => import(pathToFileURL(join(sources, name)).href);

try {
  if (artifact) {
    assert.equal(existsSync(join(root, 'src')), false, 'no source checkout inside the archive');
    assert.equal(existsSync(join(root, 'node_modules/typescript')), false, 'no dev compiler');
  }
  const options = ['--case', 'document-compare', '--output', join(home, 'runs')];
  const start = performance.now();
  const raw = run('npm', ['run', '--silent', 'agent', '--', ...options]);
  const demoMs = Math.round(performance.now() - start);
  const demo = JSON.parse(raw);
  assert.equal(demo.mode, 'fixture');
  assert.equal(demo.denominator, 4);
  assert.equal(demo.cases.length, demo.denominator);
  const coldStart = performance.now();
  for (const row of demo.cases) {
    assert.equal(row.status, 'completed');
    const directory = resolve(row.directory);
    const report = readFileSync(join(directory, 'report.md'));
    const manifest = read(join(directory, 'manifest.json'));
    assert.equal(manifest.synthetic, true);
    assert.equal(createHash('sha256').update(report).digest('hex'), row.receipt.sha256);
    assert.equal(manifest.receipt.sha256, row.receipt.sha256);
    const timeline = JSON.parse(
      run(process.execPath, [join(sources, 'agent/cli.mjs'), '--observe', directory])
    );
    assert.equal(timeline.replayable, false);
    assert.ok(timeline.entries.some((entry) => entry.runId === row.runId));
  }
  const coldReadMs = Math.round(performance.now() - coldStart);

  const { loadLiveConfig } = await load('live-config.mjs');
  await assert.rejects(loadLiveConfig(), { code: 'LIVE_BLOCKED' });
  const { ownerToolCatalog } = await load('gui-tool-catalog.mjs');
  assert.ok(ownerToolCatalog({ connectivity: {} }).tools.length > 0);
  const workspace = spawn(
    'npm',
    ['run', '--silent', 'workspace', '--', '--project', join(home, 'gui')],
    { cwd: root, env, detached: true, stdio: ['ignore', 'pipe', 'inherit'] }
  );
  const closed = once(workspace, 'close');
  const output = createInterface({ input: workspace.stdout });
  try {
    const [first] = await Promise.race([
      once(output, 'line', { signal: AbortSignal.timeout(15_000) }),
      closed.then(() => {
        throw new Error('npm run workspace exited before readiness');
      })
    ]);
    const boot = JSON.parse(first);
    assert.equal(boot.mode, 'offline-demo');
    assert.equal(boot.providerCalls, 0);
    assert.equal(new URL(boot.origin).hostname, '127.0.0.1');
    const response = await fetch(boot.origin + '/api/workspace', {
      signal: AbortSignal.timeout(5000)
    });
    assert.equal(response.status, 200);
    assert.ok((await response.json()).sources.length > 0);
  } finally {
    output.close();
    // On the Linux and macOS runners stop the whole group, not just the npm wrapper.
    if (workspace.pid && workspace.exitCode === null && workspace.signalCode === null) {
      process.kill(-workspace.pid, 'SIGTERM');
    }
    await closed;
  }
  console.log(
    JSON.stringify({
      artifact: Boolean(artifact),
      platform: process.platform,
      node: process.versions.node,
      demoMs,
      coldReadMs,
      reports: demo.denominator
    })
  );
} finally {
  rmSync(home, { recursive: true, force: true });
}

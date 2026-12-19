import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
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
    const cashInput = run(process.execPath, [
      join(root, 'dist/fixtures/planning-comparison/examples.mjs'),
      'cash'
    ]);
    const compare = join(sources, 'finance/planning/compare-cli.mts');
    const invoke = (mode, input) =>
      spawnSync(process.execPath, [compare, mode, '-'], {
        cwd: root,
        env,
        input,
        encoding: 'utf8',
        timeout: 20_000
      });
    const cash = invoke('cash', cashInput);
    assert.equal(cash.status, 0, 'packaged cash scenario runs');
    const saved = JSON.parse(cash.stdout);
    assert.equal(saved.result.original.result.monthlyAdditional, '1500.00');
    assert.equal(saved.result.original.retirementGapCents, 50_000);
    const verified = invoke('verify', cash.stdout);
    assert.equal(verified.status, 0);
    assert.equal(verified.stdout.trim(), 'Verified planning-comparison@1');
    saved.result.original.retirementGapCents += 1;
    const tampered = invoke('verify', JSON.stringify(saved));
    assert.equal(tampered.status, 1, 'a changed cent must invalidate the saved result');
    assert.match(tampered.stderr, /inconsistent receipt/);
  }
  const browserFiles = ['gui.mjs', 'financial-chart-view.mjs', 'guest.mjs', 'login.mjs'];
  for (const name of browserFiles) {
    assert.ok(existsSync(join(root, 'dist/browser', name)), name + ' is in the build output');
    for (const dir of ['gui', 'guest-ui', 'account-ui'])
      assert.equal(existsSync(join(sources, dir, name)), false, 'no source-side browser copy');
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

  const { loadLiveConfig } = await load('providers/live-config.mts');
  await assert.rejects(loadLiveConfig(), { code: 'LIVE_BLOCKED' });
  const capability = JSON.parse(
    run('npm', [
      'run',
      '--silent',
      'agent',
      '--',
      '--case',
      'skill-mcp',
      '--output',
      join(home, 'mcp')
    ])
  );
  assert.equal(capability.caseId, 'skill-mcp');
  assert.equal(capability.status, 'completed');
  assert.equal(capability.mcp?.closed, true);
  assert.equal(
    readdirSync(home, { recursive: true }).some((name) =>
      /\.(?:sqlite3?|db)(?:-(?:wal|shm|journal))?$/i.test(name)
    ),
    false
  );
  console.log(
    JSON.stringify({
      artifact: Boolean(artifact),
      platform: process.platform,
      node: process.versions.node,
      demoMs,
      coldReadMs,
      reports: demo.denominator,
      mcp: true
    })
  );
} finally {
  rmSync(home, { recursive: true, force: true });
}

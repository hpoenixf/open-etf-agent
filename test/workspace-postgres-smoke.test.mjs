import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const verifier = fileURLToPath(
  new URL('../scripts/ci/workspace-postgres-smoke.mjs', import.meta.url)
);
const fixture = readFileSync(new URL('./fixtures/workspace-quickstart-npm.mjs', import.meta.url));

function run(t, scenario) {
  const work = mkdtempSync(join(tmpdir(), 'open-etf-workspace-smoke-test-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const bin = join(work, 'bin');
  const artifact = join(work, scenario);
  mkdirSync(bin);
  mkdirSync(artifact);
  writeFileSync(join(bin, 'npm'), fixture, { mode: 0o700 });
  const browser = join(artifact, 'dist/browser');
  mkdirSync(join(browser, 'vendor'), { recursive: true });
  for (const [name, source] of Object.entries({
    'gui.mjs':
      "import './financial-chart-view.mjs';\nimport './shell-tools.mjs';\nimport './markdown.mjs';\n",
    'shell-tools.mjs': "import './request-usage.mjs';\n",
    'request-usage.mjs': '// synthetic usage module\n',
    'financial-chart-view.mjs': '// synthetic chart module\n',
    'markdown.mjs': "import './vendor/marked-16.4.2.mjs';\n",
    'vendor/marked-16.4.2.mjs': '// synthetic Markdown vendor\n'
  }))
    writeFileSync(join(browser, name), source);
  writeFileSync(
    join(artifact, 'package.json'),
    JSON.stringify({
      scripts: { workspace: 'node dist/src/gui-cli.mjs', gui: 'node dist/src/gui-cli.mjs' }
    })
  );
  const result = spawnSync(process.execPath, [verifier, artifact], {
    env: {
      PATH: [bin, dirname(process.execPath), process.env.PATH].join(delimiter),
      OPEN_ETF_TEST_POSTGRES_URL: 'postgresql://user:private-fixture-dsn-marker@127.0.0.1/test'
    },
    encoding: 'utf8',
    timeout: 25_000
  });
  assert.ifError(result.error);
  return result;
}

test('Workspace archive verifier waits for a completed turn to settle before cold comparison', (t) => {
  const result = run(t, 'settles');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.deepEqual(JSON.parse(result.stdout), {
    artifact: true,
    backend: 'postgres@1',
    originalReportReadBack: true,
    providerCalls: 0
  });
});

test('Workspace archive verifier rejects a changed cold report and emits only its failure stage', (t) => {
  const result = run(t, 'changed-report');
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(
    result.stderr,
    'Workspace PostgreSQL quickstart failure: stage=cold-report code=check-failed\n'
  );
});

test('Workspace archive verifier rejects a duplicate submission that forks the Run', (t) => {
  const result = run(t, 'changed-duplicate');
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(
    result.stderr,
    'Workspace PostgreSQL quickstart failure: stage=duplicate code=check-failed\n'
  );
});

test('Workspace archive verifier rejects stale browser bytes without forwarding response contents', (t) => {
  const result = run(t, 'changed-browser');
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(
    result.stderr,
    'Workspace PostgreSQL quickstart failure: stage=cold-workspace code=browser-asset-bytes asset=/financial-chart-view.mjs\n'
  );
});

test('Workspace archive verifier names a missing transitive module before sending a turn', (t) => {
  const result = run(t, 'missing-browser');
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(
    result.stderr,
    'Workspace PostgreSQL quickstart failure: stage=warm-workspace code=browser-asset-status asset=/request-usage.mjs\n'
  );
});

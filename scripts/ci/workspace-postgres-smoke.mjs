import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';

let stage = 'setup';
const hash = (value) => createHash('sha256').update(value).digest('hex');

async function run({ root, project, env }, role, action) {
  const args = [
    'run',
    '--silent',
    'workspace',
    '--',
    '--project',
    project,
    ...(role ? ['--role', role] : [])
  ];
  const proc = spawn('npm', args, {
    cwd: root,
    env,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const closed = once(proc, 'close');
  const lines = createInterface({ input: proc.stdout });
  // Drain errors in the subprocess, but never echo raw output that could contain configuration.
  proc.stderr.resume();
  try {
    const [first] = await Promise.race([
      once(lines, 'line', { signal: AbortSignal.timeout(15000) }),
      closed.then(() => {
        throw new Error('Workspace exited before readiness');
      })
    ]);
    const boot = JSON.parse(first);
    assert.equal(boot.mode, 'offline-demo');
    assert.equal(boot.role, role);
    assert.equal(boot.providerCalls, 0);
    assert.equal(new URL(boot.origin).hostname, '127.0.0.1');
    const request = (path, body) =>
      fetch(boot.origin + path, {
        ...(body
          ? {
              method: 'POST',
              headers: { origin: boot.origin, 'content-type': 'application/json' },
              body: JSON.stringify(body)
            }
          : {}),
        signal: AbortSignal.timeout(5000)
      });
    return await action(request);
  } finally {
    lines.close();
    if (proc.pid && proc.exitCode === null && proc.signalCode === null) {
      try {
        process.kill(-proc.pid, 'SIGTERM');
      } catch (error) {
        if (error.code !== 'ESRCH') throw error;
      }
    }
    await closed;
  }
}
async function json(req, path, status, body) {
  const response = await req(path, body);
  assert.equal(response.status, status, path);
  return response.json();
}
async function readReport(req, path) {
  const response = await req(path);
  assert.equal(response.status, 200);
  return response.text();
}
async function waitForRun(req, path) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const row = (await json(req, path, 200)).messages[0];
    assert.notEqual(row?.status, 'failed');
    // Publication can be visible before the in-memory work slot is released.
    // A settled warm snapshot can be compared strictly with the cold snapshot.
    if (row?.status === 'completed' && row.working === false) return row;
    await sleep(100);
  }
  throw new DOMException('Workspace fixture did not settle before timeout', 'TimeoutError');
}

async function assertBrowserBuild(req, root) {
  for (const name of ['gui.mjs', 'financial-chart-view.mjs', 'vendor/marked-16.4.2.mjs']) {
    const response = await req('/' + name);
    assert.equal(response.status, 200, name);
    assert.match(response.headers.get('content-type'), /javascript/);
    const artifact = join(root, 'dist/browser', name);
    assert.ok(existsSync(artifact), name + ' must exist in the browser build');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), readFileSync(artifact), name);
  }
}

async function verify() {
  const fixture = process.env.OPEN_ETF_TEST_POSTGRES_URL;
  // Only the separately provisioned local qualification database is allowed
  // here. No provider, collector, mailbox or live Workspace env is inherited.
  assert.ok(fixture, 'provision disposable PostgreSQL first');
  const target = new URL(fixture);
  assert.ok(['postgres:', 'postgresql:'].includes(target.protocol));
  assert.equal(target.hostname, '127.0.0.1');
  const artifact = process.argv[2];
  const root = realpathSync(artifact ?? process.cwd());
  if (artifact) {
    assert.equal(existsSync(join(root, 'src')), false);
    assert.equal(existsSync(join(root, 'node_modules/typescript')), false);
    const { scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    assert.equal(scripts.workspace, 'node dist/src/gui-cli.mjs');
    assert.equal(scripts.gui, scripts.workspace);
  }
  const home = mkdtempSync(join(root, '.workspace-quickstart-'));
  try {
    const project = join(home, 'project');
    const context = {
      root,
      project,
      env: {
        PATH: process.env.PATH,
        HOME: home,
        LANG: 'C',
        OPEN_ETF_AGENT_RUNTIME_STORE: 'postgres',
        OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: fixture
      }
    };
    stage = 'warm-start';
    const warm = await run(context, undefined, async (req) => {
      stage = 'warm-workspace';
      await assertBrowserBuild(req, root);
      const workspace = await json(req, '/api/workspace', 200);
      assert.equal(workspace.sources.length, 2);
      const projectRecord = JSON.parse(readFileSync(join(project, 'project.json'), 'utf8'));
      assert.equal(projectRecord.persistence, 'postgres@1');
      assert.equal(projectRecord.projectId, workspace.projectId);
      const conv = await json(req, '/api/conversations', 201, {});
      const path = '/api/conversations/' + conv.id;
      const turn = {
        messageId: 'workspace-quickstart',
        question: '核对 Alpha ETF 费率',
        sourceId: workspace.sources[0].id
      };
      stage = 'submit';
      const { runId } = await json(req, path + '/messages', 202, turn);
      stage = 'settle';
      const row = await waitForRun(req, path);
      assert.equal(row.runId, runId);
      assert.equal(row.output.publicationStatus, 'published');
      stage = 'warm-report';
      const reportPath = path + '/messages/' + turn.messageId + '/report.md';
      const original = await readReport(req, reportPath);
      assert.match(original, /Alpha ETF 的年管理费率为 0.20%/);
      assert.equal(hash(original), row.output.report.sha256);
      assert.equal(row.output.sources.length, 1);
      assert.equal(hash(row.output.sources[0].text), row.output.sources[0].sha256);
      return { path, turn, original, reportPath, row, projectId: workspace.projectId };
    });
    stage = 'cold-start';
    await run(context, 'web', async (req) => {
      stage = 'cold-workspace';
      await assertBrowserBuild(req, root);
      assert.equal((await json(req, '/api/workspace', 200)).projectId, warm.projectId);
      stage = 'cold-report';
      assert.equal(await readReport(req, warm.reportPath), warm.original);
      stage = 'cold-state';
      assert.deepEqual((await json(req, warm.path, 200)).messages, [warm.row]);
      stage = 'duplicate';
      const duplicate = await json(req, warm.path + '/messages', 202, warm.turn);
      assert.equal(duplicate.runId, warm.row.runId);
      assert.deepEqual((await json(req, warm.path, 200)).messages, [warm.row]);
    });
    stage = 'storage-check';
    const files = readdirSync(project, { recursive: true });
    assert.deepEqual(
      files.filter((name) => /\.(?:sqlite3?|db)(?:-(?:wal|shm|journal))?$/i.test(name)),
      []
    );
    stage = 'cleanup';
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
  console.log(
    JSON.stringify({
      artifact: Boolean(artifact),
      backend: 'postgres@1',
      originalReportReadBack: true,
      providerCalls: 0
    })
  );
}

try {
  await verify();
} catch (error) {
  // The CI wrapper only forwards this fixed stage/code vocabulary, never raw
  // assertions, HTTP response bodies, subprocess output or connection details.
  const code =
    error?.name === 'TimeoutError' || error?.cause?.name === 'TimeoutError'
      ? 'timeout'
      : error?.code === 'ERR_ASSERTION'
        ? 'check-failed'
        : 'unclassified';
  console.error(`Workspace PostgreSQL quickstart failure: stage=${stage} code=${code}`);
  process.exitCode = 1;
}

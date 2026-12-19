import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import {
  createResearchProject,
  submitResearchTask,
  workResearchTask,
  inspectResearchTask,
  inspectResearchCapacity,
  readResearchPublication
} from '../src/research-project/project.mts';
import {
  OPENCODE_GO_OWNER_PROVIDER,
  OPENCODE_GO_CURRENT_ENDPOINT
} from '../src/providers/chat.mts';
import { withExistingPostgresSession } from '../src/postgres/async-transaction.mts';

const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const enabled = { skip: !connectionString && 'requires disposable PostgreSQL', timeout: 45000 };
async function fixture(t) {
  await mkdir('test-output', { recursive: true });
  const dir = await mkdtemp(resolve('test-output/upgrade-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = {
    OPEN_ETF_AGENT_RUNTIME_STORE: 'postgres',
    OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: connectionString
  };
  for (const [key, value] of Object.entries(env)) {
    const saved = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (saved === undefined) delete process.env[key];
      else process.env[key] = saved;
    });
  }
  const projectDir = join(dir, 'private-workspace');
  const { projectId } = await createResearchProject({
    directory: projectDir,
    config: {
      schemaVersion: 'research-project@1',
      capabilities: ['report'],
      gateway: {
        mode: 'live',
        provider: OPENCODE_GO_OWNER_PROVIDER,
        protocol: 'chat-completions',
        endpoint: OPENCODE_GO_CURRENT_ENDPOINT,
        model: 'glm-5.3-flash',
        apiKeyEnv: 'UNUSED_FIXTURE_KEY'
      }
    }
  });
  const inventory = { projectId, installedVersion: '1.4.1', intakePaused: true, taskIds: [] };
  const path = join(dir, 'inventory.json');
  async function check(code, patch = {}, settings = {}) {
    await writeFile(path, JSON.stringify({ ...inventory, ...patch }));
    const guard =
      'data:text/javascript,' + encodeURIComponent('globalThis.fetch=()=>process.exit(91)');
    const result = await promisify(execFile)(
      process.execPath,
      ['--import', guard, 'src/research-project/upgrade-check.mts', projectDir, path],
      { env: { PATH: process.env.PATH, ...env, ...settings }, timeout: 10000 }
    ).catch((error) => error);
    assert.equal(result.stderr, '');
    assert.doesNotMatch(
      result.stdout,
      /private-|postgresql|UNUSED_FIXTURE|snapshot|ticketId|rootId/
    );
    assert.equal(result.code ?? 0, code, result.stdout);
    return JSON.parse(result.stdout);
  }
  async function submit(runId) {
    const task = { projectDir, runId };
    await submitResearchTask({
      ...task,
      question: 'private-question',
      sourceManifestSha256: null,
      authorization: { providerApproved: true, dataApproved: true, costApproved: true }
    });
    inventory.taskIds.push(runId);
    return task;
  }
  return { check, submit, projectId, projectDir };
}

test(
  'only a paused and independently inventoried PostgreSQL project can be clear',
  enabled,
  async (t) => {
    const { check, projectDir } = await fixture(t);
    const idle = await check(0);
    assert.equal(idle.status, 'clear');
    assert.equal(idle.complete, true);
    assert.deepEqual(idle.tasks, []);
    for (const patch of [
      { intakePaused: false },
      { installedVersion: 'unknown' },
      { taskIds: ['private-missing'] },
      { projectId: 'wrong' }
    ]) {
      assert.equal((await check(2, patch)).status, 'unknown');
    }
    assert.equal(
      (
        await check(
          2,
          {},
          { OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: 'postgresql://127.0.0.1:1/private-db' }
        )
      ).complete,
      false
    );
    await rename(join(projectDir, 'tasks'), join(projectDir, 'hidden'));
    assert.equal((await check(2)).complete, false);
  }
);

test(
  'a pending Run, a held dispatch and an old Host block without changing the lease, tickets or answer',
  enabled,
  async (t) => {
    const { check, submit, projectId } = await fixture(t);
    const task = await submit('private-run');
    const observe = async () => ({
      run: (await inspectResearchTask(task)).run,
      capacity: await inspectResearchCapacity(task),
      output: await readResearchPublication(task)
    });
    const initial = await observe();
    assert.equal((await check(2, { taskIds: [] })).status, 'unknown');
    assert.equal((await check(1)).tasks[0].state, 'active');
    assert.deepEqual(await observe(), initial);
    const entered = Promise.withResolvers(),
      resume = Promise.withResolvers();
    let calls = 0;
    const worker = workResearchTask({
      ...task,
      apiKey: 'fixture',
      ownerAdmission: true,
      async fetchImpl() {
        calls++;
        entered.resolve();
        await resume.promise;
        return Response.json({
          choices: [
            { message: { role: 'assistant', content: 'private-answer' }, finish_reason: 'stop' }
          ]
        });
      }
    });
    try {
      await Promise.race([entered.promise, worker.then(() => assert.fail('missing dispatch'))]);
      const held = await observe();
      assert.equal(held.capacity.requests[0].state, 'dispatched');
      const report = await check(1);
      assert.equal(report.tasks[0].uncertain, true);
      assert.equal(report.tasks[0].leased, true);
      assert.deepEqual(await observe(), held);
    } finally {
      resume.resolve();
      await worker;
    }
    const completed = await observe();
    assert.equal(completed.output.publication.content.text, 'private-answer');
    assert.equal((await check(0)).tasks[0].output, 'readable');
    assert.deepEqual(await observe(), completed);
    await withExistingPostgresSession(
      { connectionString, workspace: projectId, namespace: task.runId },
      { profileVersions: [2, 3, 6, 7], readOnly: false },
      async (tx) => {
        const change = await tx.query(
          "UPDATE runs SET snapshot=replace(snapshot,'tool-host@2','tool-host@1') WHERE snapshot LIKE '%tool-host@2%'"
        );
        assert.equal(change.rowCount, 1);
      }
    );
    const legacy = await observe();
    const old = await check(1);
    assert.equal(old.tasks[0].execution, 'incompatible');
    assert.equal(old.tasks[0].output, 'readable');
    assert.deepEqual(await observe(), legacy);
    assert.equal(calls, 1);
  }
);

test(
  'a manifest from another project cannot turn an invisible Session into an idle result',
  enabled,
  async (t) => {
    const original = await fixture(t);
    const other = await fixture(t);
    const { runId } = await original.submit('private-scope');
    await copyFile(
      join(original.projectDir, 'tasks', runId + '.json'),
      join(other.projectDir, 'tasks', runId + '.json')
    );
    const report = await other.check(2, { taskIds: [runId] });
    assert.equal(report.status, 'unknown');
    assert.deepEqual(report.tasks, [{ index: 0, state: 'unknown' }]);
    assert.equal((await original.check(1)).tasks[0].state, 'active');
  }
);

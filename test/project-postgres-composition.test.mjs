import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import pg from 'pg';
import {
  POSTGRES_SCOPE_LOCK,
  postgresOwnerScope,
  postgresScopeLockKey
} from '../src/postgres-owner-scope.mjs';
import { newProjectPersistence, projectPostgres } from '../src/project-persistence.mjs';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../src/research-cli.mjs', import.meta.url));
const storeKey = 'OPEN_ETF_AGENT_RUNTIME_STORE';
const databaseKey = 'OPEN_ETF_AGENT_RUNTIME_DATABASE_URL';
const record = {
  schemaVersion: 'research-project-record@2',
  projectId: 'ef374c19-a32d-4672-b7f9-c5d714ee9d82'
};
const config = {
  schemaVersion: 'research-project@1',
  gateway: { mode: 'fixture', provider: 'test', protocol: 'fixture@1', model: 'composition' },
  capabilities: ['report']
};
const syntheticUri = 'postgresql:///synthetic_project';
const fixtureUrl = process.env.OPEN_ETF_TEST_POSTGRES_URL;

function localEnvironment() {
  const env = { ...process.env };
  delete env[storeKey];
  delete env[databaseKey];
  return env;
}

async function runCli(project, env, args, executable = cli) {
  const { stdout } = await exec(process.execPath, [executable, ...args, '--project', project], {
    env,
    timeout: 45000
  });
  return JSON.parse(stdout);
}

function withoutPostgresBridge(env) {
  const guard =
    'data:text/javascript,' +
    encodeURIComponent(
      `let waited = false;
       Atomics.wait = () => { waited = true; throw Error('unexpected synchronous PostgreSQL bridge') };
       process.on('exit', () => { if (waited) process.exitCode = 1 })`
    );
  return { ...env, NODE_OPTIONS: '--import=' + guard };
}

async function assertCliError(project, env, args, expected, executable = cli) {
  await assert.rejects(runCli(project, env, args, executable), (error) => {
    assert.ok(error.code > 0, 'CLI must exit unsuccessfully');
    assert.match(error.stderr, expected);
    return true;
  });
}

async function directory(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'etf-project-postgres-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function writeInput(root, name, value) {
  const path = join(root, name);
  await writeFile(path, JSON.stringify(value));
  return path;
}

test('Project profile only persists the selected backend and recovers its stable workspace', () => {
  assert.equal(newProjectPersistence({}), undefined);
  const selection = { [storeKey]: 'postgres', [databaseKey]: syntheticUri };
  const persistence = newProjectPersistence(selection);
  assert.equal(persistence, 'postgres@1');
  const sealed = { ...record, persistence };
  assert.deepEqual(projectPostgres(sealed, { [databaseKey]: syntheticUri }), {
    workspace: record.projectId,
    connectionString: syntheticUri
  });
  assert.equal(projectPostgres(record, {}), undefined);
  assert.throws(() => projectPostgres(sealed, {}), { code: 'PROJECT_POSTGRES_URL_REQUIRED' });
  assert.throws(() => projectPostgres({ ...sealed, projectId: null }, selection), {
    code: 'PROJECT_PERSISTENCE_BINDING_INVALID'
  });
  assert.throws(() => projectPostgres({ ...record, persistence: 'unknown' }, selection), {
    code: 'PROJECT_PERSISTENCE_BINDING_INVALID'
  });
});

test('Project profile rejects ambiguous configuration and binding changes', () => {
  assert.throws(() => newProjectPersistence({ [databaseKey]: syntheticUri }), {
    code: 'PROJECT_PERSISTENCE_CONFIG_INVALID'
  });
  assert.throws(() => newProjectPersistence({ [storeKey]: '' }), {
    code: 'PROJECT_PERSISTENCE_CONFIG_INVALID'
  });
  assert.throws(() => projectPostgres(record, { [storeKey]: 'postgres' }), {
    code: 'PROJECT_POSTGRES_FRESH_WORKSPACE_REQUIRED'
  });
  assert.throws(() => projectPostgres(record, { [databaseKey]: syntheticUri }), {
    code: 'PROJECT_POSTGRES_FRESH_WORKSPACE_REQUIRED'
  });
  assert.throws(
    () =>
      projectPostgres(
        { ...record, persistence: 'postgres@1' },
        { [databaseKey]: 'file:///fixture' }
      ),
    { code: 'PROJECT_POSTGRES_URL_INVALID' }
  );
});

test('Project CLI rejects an existing local workspace when hosted persistence is required', async (t) => {
  const root = await directory(t);
  const project = join(root, 'project');
  const input = await writeInput(root, 'config.json', config);
  const local = localEnvironment();
  await runCli(project, local, ['project', 'init', '--config', input]);
  const before = await readdir(project, { recursive: true });
  await assertCliError(
    project,
    { ...local, [storeKey]: 'postgres', [databaseKey]: syntheticUri },
    ['project', 'inspect'],
    /PROJECT_POSTGRES_FRESH_WORKSPACE_REQUIRED/
  );
  assert.deepEqual((await readdir(project, { recursive: true })).sort(), before.sort());
  assert.equal(
    JSON.parse(await readFile(join(project, 'project.json'), 'utf8')).persistence,
    undefined
  );
});

test('Project CLI refuses incomplete hosted configuration before creating local ledgers', async (t) => {
  const root = await directory(t);
  const project = join(root, 'project');
  const input = await writeInput(root, 'config.json', config);
  const env = { ...localEnvironment(), [storeKey]: 'postgres' };
  await assertCliError(
    project,
    env,
    ['project', 'init', '--config', input],
    /PROJECT_POSTGRES_URL_REQUIRED/
  );
  assert.deepEqual(await readdir(project), []);
});

test(
  'PostgreSQL Project survives independent CLI processes and local maintenance opens no SQLite files',
  { skip: !fixtureUrl && 'requires a freshly migrated isolated PostgreSQL role and database' },
  async (t) => {
    const root = await directory(t);
    const project = join(root, 'project');
    const env = { ...localEnvironment(), [storeKey]: 'postgres', [databaseKey]: fixtureUrl };
    const init = ['project', 'init', '--config', await writeInput(root, 'config.json', config)];
    const unavailable = { ...env, [databaseKey]: 'postgresql://127.0.0.1:1/unavailable_fixture' };
    await assertCliError(project, unavailable, init, /POSTGRES_UNAVAILABLE/);
    const seed = JSON.parse(await readFile(join(project, 'project-init.json'), 'utf8'));
    assert.deepEqual(Object.keys(seed).sort(), ['configSha256', 'projectId', 'schemaVersion']);
    const initial = await runCli(project, env, init);
    assert.equal(initial.projectId, seed.projectId);
    assert.equal(initial.persistence, 'postgres@1');
    const question = join(root, 'question.txt');
    await writeFile(question, 'What does the synthetic document contain?');
    const source = join(root, 'source.md');
    await writeFile(source, 'A synthetic Project persistence fixture.\n');
    const files = await writeInput(root, 'files.json', [source]);
    const bundle = await runCli(project, env, ['source', 'import', '--files', files]);
    const run = 'project-cold';
    const submitted = await runCli(project, withoutPostgresBridge(env), [
      'run',
      'submit',
      '--run',
      run,
      '--question',
      question,
      '--manifest',
      bundle.manifestSha256
    ]);
    // The real CLI must only need an MVCC snapshot, even when a writer owns
    // this Session. Refuse the old main-thread driver on the complete read path.
    const readEnv = withoutPostgresBridge(env);
    const writer = new pg.Client({ connectionString: fixtureUrl });
    await writer.connect();
    try {
      const scope = postgresOwnerScope({ workspace: initial.projectId, namespace: run }, 'session');
      await writer.query('BEGIN');
      await writer.query(POSTGRES_SCOPE_LOCK, [postgresScopeLockKey(scope)]);
      const reopened = await runCli(project, readEnv, ['run', 'inspect', '--run', run]);
      assert.equal(submitted.run.status, 'active');
      assert.equal(reopened.grantId, submitted.grantId);
      assert.deepEqual(reopened.run, submitted.run);
      assert.equal(
        (await runCli(project, readEnv, ['project', 'inspect'])).projectId,
        initial.projectId
      );
    } finally {
      await writer.end();
    }
    const capacity = await runCli(project, readEnv, ['capacity', 'inspect', '--run', run]);
    assert.equal(capacity.projectId, initial.projectId);
    assert.deepEqual(capacity.requests, []);
    assert.deepEqual(
      (await runCli(project, readEnv, ['capacity', 'maintain', '--run', run])).items,
      []
    );
    const cancelled = await runCli(project, readEnv, ['run', 'cancel', '--run', run]);
    assert.deepEqual(await runCli(project, readEnv, ['run', 'inspect', '--run', run]), cancelled);
    assert.equal(cancelled.run.status, 'cancelled');
    assert.equal(cancelled.run.rootStatus, 'cancelled');
    assert.equal(cancelled.run.rootUsage.model, 0);

    const revised = { ...initial.config, limits: { ...initial.config.limits, timeoutMs: 17000 } };
    const changed = await runCli(project, env, [
      'project',
      'update',
      '--config',
      await writeInput(root, 'revision.json', revised),
      '--expected-config',
      initial.configSha256
    ]);
    assert.equal(changed.persistence, 'postgres@1');
    assert.notEqual(initial.configSha256, changed.configSha256);
    assert.equal((await runCli(project, env, ['project', 'inspect'])).projectId, initial.projectId);

    await assertCliError(
      project,
      { ...localEnvironment(), [storeKey]: 'postgres' },
      ['project', 'inspect'],
      /PROJECT_POSTGRES_URL_REQUIRED/
    );
    await assertCliError(project, unavailable, ['project', 'inspect'], /POSTGRES_UNAVAILABLE/);
    const filesAfter = await readdir(project, { recursive: true });
    assert.equal(
      filesAfter.some((name) => /\.sqlite(?:$|-)/.test(name)),
      false
    );
    for (const file of ['project.json', 'project-init.json']) {
      const body = await readFile(join(project, file), 'utf8');
      assert.equal(body.includes(fixtureUrl), false);
      assert.equal(JSON.parse(body).projectId, initial.projectId);
    }
  }
);

test(
  'scheduled PostgreSQL CLI cancellation preserves the occurrence and run across cold readback',
  { skip: !fixtureUrl && 'requires a migrated disposable PostgreSQL role' },
  async (t) => {
    const root = await directory(t);
    const project = join(root, 'scheduled');
    const env = { ...localEnvironment(), [storeKey]: 'postgres', [databaseKey]: fixtureUrl };
    const guarded = withoutPostgresBridge(env);
    const cfg = await writeInput(root, 'config.json', {
      ...config,
      capabilities: ['report', 'schedule']
    });
    await runCli(project, env, ['project', 'init', '--config', cfg]);
    const source = join(root, 'source.md');
    const question = join(root, 'question.txt');
    await writeFile(source, 'Synthetic source for an isolated schedule.');
    await writeFile(question, 'Describe the source.');
    const files = await writeInput(root, 'files.json', [source]);
    const bundle = await runCli(project, env, ['source', 'import', '--files', files]);

    for (const materialized of [false, true]) {
      const run = materialized ? 'materialized' : 'unstarted';
      const due = Date.now() + (materialized ? 1500 : 60000);
      const schedule = await writeInput(root, run + '.json', {
        scheduleId: 'schedule-' + run,
        definitionRevision: 1,
        scheduledInstant: new Date(due).toISOString(),
        timeZone: 'UTC',
        maxLatenessMs: 60000
      });
      const args = [
        'schedule',
        'confirm',
        '--confirm-once',
        '--run',
        run,
        '--question',
        question,
        '--manifest',
        bundle.manifestSha256,
        '--schedule',
        schedule
      ];
      const original = await runCli(project, guarded, args);
      assert.equal(original.schedule.state, 'confirmed');
      if (materialized) {
        await new Promise((resolve) => setTimeout(resolve, Math.max(0, due - Date.now() + 10)));
        const module = new URL('../src/research-project.mjs', import.meta.url).href;
        const script =
          'const {materializeResearchScheduledTask} = await import(process.argv[1]); ' +
          'console.log(JSON.stringify(await materializeResearchScheduledTask({projectDir: process.argv[2], runId: process.argv[3]})))';
        const materialize = async () => {
          const { stdout } = await exec(
            process.execPath,
            ['--input-type=module', '-e', script, module, project, run],
            { env: guarded }
          );
          return JSON.parse(stdout);
        };
        const [first, second] = await Promise.all([materialize(), materialize()]);
        assert.equal(first.state, 'materialized');
        assert.ok(first.runId);
        assert.deepEqual(second, first);
      }
      const cancelled = await runCli(project, guarded, ['schedule', 'cancel', '--run', run]);
      assert.equal(cancelled.schedule.state, 'cancelled');
      assert.deepEqual(cancelled.schedule.envelope, original.schedule.envelope);
      if (materialized) assert.equal(cancelled.run.status, 'cancelled');
      else assert.equal(cancelled.run, null);
      assert.deepEqual(
        await runCli(project, guarded, ['schedule', 'inspect', '--run', run]),
        cancelled
      );
      assert.deepEqual(
        await runCli(project, guarded, ['schedule', 'cancel', '--run', run]),
        cancelled
      );
    }
  }
);

// The old binary and its local state are frozen before the hosted writer starts.
async function prepareRetainedProject(t) {
  const root = await directory(t);
  const old = join(root, 'v1.0.13');
  const repository = fileURLToPath(new URL('../', import.meta.url));
  const release = 'cc5342888054fe439984903d98bfa5b45a46d69e';
  const archive = join(root, 'release.tar');
  await mkdir(old);
  await exec(
    'git',
    [
      'archive',
      '--format=tar',
      '--output=' + archive,
      release,
      'src',
      'package.json',
      'package-lock.json'
    ],
    { cwd: repository }
  );
  await exec('tar', ['-xf', archive, '-C', old]);
  const readPackages = async (dir) =>
    JSON.parse(await readFile(join(dir, 'package-lock.json'), 'utf8')).packages;
  const installed = await readPackages(repository);
  for (const [path, entry] of Object.entries(await readPackages(old))) {
    if (!path) continue;
    assert.equal(installed[path]?.version, entry.version, path);
    assert.equal(installed[path]?.integrity, entry.integrity, path);
  }
  await symlink(join(repository, 'node_modules'), join(old, 'node_modules'), 'dir');
  const executable = join(old, 'src', 'research-cli.mjs');
  const env = localEnvironment();
  const project = join(root, 'retained-project');
  await runCli(
    project,
    env,
    ['project', 'init', '--config', await writeInput(root, 'config.json', config)],
    executable
  );
  const question = join(root, 'question.txt'),
    source = join(root, 'source.md');
  await writeFile(question, 'Read the retained synthetic source.');
  await writeFile(source, 'Synthetic retained workspace.\n');
  const files = await writeInput(root, 'files.json', [source]);
  const imported = await runCli(project, env, ['source', 'import', '--files', files], executable);
  const id = 'retained-before-cutover';
  await runCli(
    project,
    env,
    ['run', 'submit', '--run', id, '--question', question, '--manifest', imported.manifestSha256],
    executable
  );
  const snapshot = await runCli(project, env, ['run', 'cancel', '--run', id], executable);
  assert.equal(snapshot.run.status, 'cancelled');
  assert.equal(snapshot.run.rootUsage.model, 0);
  return { executable, project, env, id, snapshot };
}

test(
  'PostgreSQL capacity audit reopens the alternate owner and v1.0.13 cold rollback preserves both project histories',
  { skip: !fixtureUrl && 'requires a freshly migrated isolated PostgreSQL role and database' },
  async (t) => {
    const retained = await prepareRetainedProject(t);
    const savedStore = process.env[storeKey],
      savedDatabase = process.env[databaseKey];
    const originalFetch = globalThis.fetch;
    t.after(() => {
      if (savedStore === undefined) delete process.env[storeKey];
      else process.env[storeKey] = savedStore;
      if (savedDatabase === undefined) delete process.env[databaseKey];
      else process.env[databaseKey] = savedDatabase;
      globalThis.fetch = originalFetch;
    });
    process.env[storeKey] = 'postgres';
    process.env[databaseKey] = fixtureUrl;
    globalThis.fetch = () => {
      throw new Error('The fixture has no external transport');
    };
    const { createResearchProject, submitResearchTask, workResearchTask } =
      await import('../src/research-project.mjs');
    const { OPENCODE_GO_CURRENT_ENDPOINT, OPENCODE_GO_OWNER_PROVIDER } =
      await import('../src/gateway.mjs');
    const { OPENAI_RESPONSES_ENDPOINT, OPENAI_RESPONSES_MODEL } =
      await import('../src/openai-responses-gateway.mjs');
    const project = join(await directory(t), 'project');
    const owner = {
      ...config,
      gateway: {
        mode: 'live',
        provider: OPENCODE_GO_OWNER_PROVIDER,
        protocol: 'chat-completions',
        endpoint: OPENCODE_GO_CURRENT_ENDPOINT,
        model: 'glm-5.3-flash',
        apiKeyEnv: 'UNUSED_FIXTURE_KEY'
      },
      ownerOpenAIResponses: {
        profile: 'owner-gpt-6-1-terra@1',
        maxOutputTokens: 2048,
        maxAttempts: 2
      }
    };
    await createResearchProject({ directory: project, config: owner });
    const runId = 'alternate-read';
    await submitResearchTask({
      projectDir: project,
      runId,
      sourceManifestSha256: null,
      question: 'Synthetic fallback audit.',
      authorization: {
        providerApproved: true,
        dataApproved: true,
        costApproved: true,
        openAIApproved: true
      }
    });
    let calls = 0;
    const result = await workResearchTask({
      projectDir: project,
      runId,
      ownerAdmission: true,
      apiKey: 'synthetic-primary',
      openAIKey: 'synthetic-alternate',
      goHealth: { outage: () => true, observe() {} },
      fetchImpl: async (url, options) => {
        assert.equal(url.href, OPENAI_RESPONSES_ENDPOINT);
        assert.equal(options.method, 'POST');
        calls++;
        return Response.json({
          object: 'response',
          model: OPENAI_RESPONSES_MODEL,
          status: 'completed',
          output: [
            {
              type: 'message',
              role: 'assistant',
              status: 'completed',
              content: [{ type: 'output_text', text: 'Synthetic alternate answer.' }]
            }
          ]
        });
      }
    });
    assert.equal(result.run.status, 'completed');
    const capacity = await runCli(project, withoutPostgresBridge(process.env), [
      'capacity',
      'inspect',
      '--run',
      runId
    ]);
    assert.equal(capacity.requests.length, 1);
    assert.equal(capacity.requests[0].fallbackModel, OPENAI_RESPONSES_MODEL);
    assert.equal(capacity.requests[0].state, 'completed');
    const report = await runCli(project, withoutPostgresBridge(process.env), [
      'report',
      'inspect',
      '--run',
      runId
    ]);
    assert.equal(report.publicationStatus, 'published');
    assert.equal(report.publication.content.text, 'Synthetic alternate answer.');

    // Intake is quiesced. The only ticket is settled and its publication has
    // been read before switching back to the old runtime's own project.
    await assertCliError(
      project,
      retained.env,
      ['run', 'inspect', '--run', runId],
      /PROJECT_INVALID_FIELDS/,
      retained.executable
    );
    const old = await runCli(
      retained.project,
      retained.env,
      ['run', 'inspect', '--run', retained.id],
      retained.executable
    );
    assert.deepEqual(old, retained.snapshot);
    assert.deepEqual(
      await runCli(project, withoutPostgresBridge(process.env), [
        'capacity',
        'inspect',
        '--run',
        runId
      ]),
      capacity
    );
    const preserved = await runCli(project, withoutPostgresBridge(process.env), [
      'report',
      'inspect',
      '--run',
      runId
    ]);
    assert.deepEqual(preserved.publication, report.publication);
    assert.equal(calls, 1);
    assert.equal(
      (await readdir(project, { recursive: true })).some((name) => /\.sqlite(?:$|-)/.test(name)),
      false
    );
  }
);

test(
  'the real PostgreSQL Project initializes Admission without constructing a legacy driver',
  { skip: !fixtureUrl && 'requires a disposable PostgreSQL role' },
  async (t) => {
    const root = await directory(t);
    const project = join(root, 'project');
    const definition = await writeInput(root, 'config.json', config);
    // This command creates Admission but no Session, so no PostgreSQL driver
    // Worker may exist. Retain real warnings and require successful cold inspect.
    const guard =
      'data:text/javascript,' +
      encodeURIComponent(`
        import threads from 'node:worker_threads';
        import { syncBuiltinESMExports } from 'node:module';
        const ActualWorker = threads.Worker;
        threads.Worker = class extends ActualWorker {
          constructor(source, ...rest) {
            if (String(source).endsWith('/postgres-client-worker.mjs')) process.exit(91);
            super(source, ...rest);
          }
        };
        syncBuiltinESMExports();
        Atomics.wait = () => { process.exit(92) };`);
    const env = {
      ...localEnvironment(),
      [storeKey]: 'postgres',
      [databaseKey]: fixtureUrl,
      NODE_OPTIONS: '--import=' + guard
    };
    const initial = await runCli(project, env, ['project', 'init', '--config', definition]);
    assert.equal(initial.persistence, 'postgres@1');
    const reopened = await runCli(project, env, ['project', 'inspect']);
    assert.deepEqual(reopened, initial);
    assert.ok(
      (await readdir(project, { recursive: true })).every((path) => !path.endsWith('.sqlite'))
    );
  }
);

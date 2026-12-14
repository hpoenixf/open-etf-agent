import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, readdir, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createResearchProject } from '../src/research-project/project.mts';
import { importProjectSources } from '../src/research-project/sources.mts';
import { runResearchCli, parseResearchArguments } from '../src/research-project/cli.mts';
test('once CLI confirms, lists, inspects and cancels a real Project without credentials', async () => {
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp(resolve('test-output/scheduled-cli-'));
  const out = [],
    err = [];
  const io = { stdout: { write: (s) => out.push(s) }, stderr: { write: (s) => err.push(s) } };
  const cli = (...args) => runResearchCli(['schedule', ...args, '--project', root], io);
  try {
    await createResearchProject({
      directory: root,
      config: {
        schemaVersion: 'research-project@1',
        gateway: { mode: 'fixture', provider: 'test', protocol: 'fixture@1', model: 'synthetic' },
        capabilities: ['report', 'schedule']
      }
    });
    const source = join(root, 'source.md'),
      question = join(root, 'question.txt'),
      schedule = join(root, 'schedule-input.json');
    await writeFile(source, 'SYNTHETIC source.');
    await writeFile(question, 'Read the source.');
    const bundle = await importProjectSources({ projectDir: root, files: [source] });
    await writeFile(
      schedule,
      JSON.stringify({
        scheduleId: 'cli-once',
        definitionRevision: 1,
        scheduledInstant: new Date(Date.now() + 60000).toISOString(),
        timeZone: 'UTC',
        maxLatenessMs: 10000
      })
    );
    assert.equal(
      await cli(
        'confirm',
        '--run',
        'once',
        '--question',
        question,
        '--manifest',
        bundle.manifestSha256,
        '--schedule',
        schedule,
        '--confirm-once'
      ),
      0,
      err.join('')
    );
    assert.equal(await cli('list'), 0);
    assert.equal(JSON.parse(out.at(-1)).items.length, 1);
    assert.equal(await cli('inspect', '--run', 'once'), 0);
    assert.equal(await cli('run-due'), 1);
    assert.equal(JSON.parse(err.at(-1)).error, 'CLI_REQUIRED_OPTION');
    assert.equal(await cli('cancel', '--run', 'once'), 0);
    assert.equal(JSON.parse(out.at(-1)).schedule.state, 'cancelled');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test('once CLI rejects recurrence, missing confirmation and invalid batch bounds', () => {
  assert.throws(
    () => parseResearchArguments(['schedule', 'run-due', '--project', 'x', '--cron', '*']),
    { code: 'CLI_UNKNOWN_OPTION' }
  );
  assert.throws(() =>
    parseResearchArguments([
      'schedule',
      'confirm',
      '--project',
      'x',
      '--run',
      'x',
      '--question',
      'q',
      '--manifest',
      'x',
      '--schedule',
      's'
    ])
  );
});

test(
  'standalone scheduled CLI pins a PostgreSQL Project, keeps the same original report, and never replays a wake',
  {
    skip: !process.env.V127_COMPOSITION_ROOT && 'run scripts/acceptance/v127-project-postgres.sh',
    timeout: 50_000
  },
  async () => {
    const entry = resolve('src/research-cli.mjs');
    const preload = resolve('test/fixtures/scheduled-tasks-cli-transport.mjs');
    const seed = resolve('test/fixtures/schedule-delivery-project-postgres.mjs');
    const directory = join(process.env.V127_COMPOSITION_ROOT, 'once-scheduled-cli');
    await mkdir(directory);
    const env = {
      ...process.env,
      OPEN_ETF_V127_FIXTURE_KEY: 'synthetic-only',
      ONCE_PG_TRANSPORT_DIR: directory
    };
    const localOnly = {
      OPEN_ETF_AGENT_RUNTIME_STORE: undefined,
      OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: undefined
    };
    const exec = promisify(execFile);
    const run = (args, extra) =>
      exec(process.execPath, args, {
        env: { ...env, ...extra },
        timeout: 15_000,
        maxBuffer: 2 ** 20
      });
    const cli = (args, extra) =>
      run(['--no-experimental-sqlite', '--import', preload, entry, ...args], extra);
    const parsed = async (args) => JSON.parse((await cli(args)).stdout);
    const prior = JSON.parse(
      (await run([seed, 'seed-local', join(directory, 'old')], localOnly)).stdout
    );
    const seeded = JSON.parse((await run([seed, 'seed', directory])).stdout);
    const files = (path) => readdir(path, { recursive: true });
    const oldFiles = (await files(prior.projectDir)).sort();
    const bound = ['--project', seeded.projectDir];
    const due = Date.now() + 4000,
      runId = 'once-research-cli';
    const scheduleFile = join(directory, 'schedule-input.json'),
      question = join(directory, 'question.txt');
    await writeFile(question, 'Read and preserve the original synthetic evidence.');
    await writeFile(
      scheduleFile,
      JSON.stringify({
        scheduleId: 'once-verified-pg',
        definitionRevision: 1,
        scheduledInstant: new Date(due).toISOString(),
        timeZone: 'UTC',
        maxLatenessMs: 30000
      })
    );
    const confirmed = await parsed([
      'schedule',
      'confirm',
      ...bound,
      '--run',
      runId,
      '--question',
      question,
      '--manifest',
      seeded.sourceManifestSha256,
      '--schedule',
      scheduleFile,
      '--confirm-once',
      '--approve-provider',
      '--approve-data',
      '--approve-cost'
    ]);
    assert.equal(confirmed.schedule.state, 'confirmed');
    assert.equal(confirmed.run, null);
    await new Promise((resume) => setTimeout(resume, Math.max(0, due - Date.now() + 15)));
    const before = await parsed(['schedule', 'inspect', ...bound, '--run', runId]);
    const wake = (projectDir, projectId = seeded.projectId) => [
      'schedule',
      'run-due',
      '--project',
      projectDir,
      ...(projectId ? ['--project-id', projectId] : [])
    ];
    const requireError = async (args, code, settings) =>
      assert.rejects(
        cli(args, settings),
        (error) => error.code === 1 && !error.stdout && JSON.parse(error.stderr).error === code
      );
    await requireError(wake(seeded.projectDir, null), 'CLI_REQUIRED_OPTION');
    await requireError(wake(seeded.projectDir, 'invalid'), 'PROJECT_POSTGRES_BINDING_INVALID');
    await requireError(
      wake(seeded.projectDir, '00000000-0000-4000-8000-000000000000'),
      'PROJECT_POSTGRES_BINDING_MISMATCH'
    );
    await requireError(wake(seeded.projectDir), 'PROJECT_POSTGRES_REQUIRED', localOnly);
    await requireError(wake(seeded.projectDir), 'POSTGRES_UNAVAILABLE', {
      OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: 'postgresql://fixture@127.0.0.1:1/unreachable'
    });
    await requireError(
      wake(prior.projectDir, prior.projectId),
      'PROJECT_POSTGRES_FRESH_WORKSPACE_REQUIRED'
    );
    assert.deepEqual((await files(prior.projectDir)).sort(), oldFiles);
    assert.deepEqual(await parsed(['schedule', 'inspect', ...bound, '--run', runId]), before);
    const receipts = join(directory, 'once-transport.log');
    await assert.rejects(readFile(receipts), { code: 'ENOENT' });

    const firstPair = await Promise.all([
      parsed(wake(seeded.projectDir)),
      parsed(wake(seeded.projectDir))
    ]);
    assert.equal(
      firstPair.flatMap((result) => result.items).filter((item) => item.workerStatus === 'settled')
        .length,
      1
    );
    const after = await parsed(['schedule', 'inspect', ...bound, '--run', runId]);
    assert.equal(after.run.status, 'completed');
    assert.deepEqual(after.run.rootUsage, { model: 3, tool: 2 });
    assert.equal(after.projectId, seeded.projectId);
    assert.equal(after.grantId, confirmed.grantId);
    const report = await parsed(['run', 'report', ...bound, '--run', runId]);
    assert.match(report.report.text, /原始报告/);
    assert.equal(
      report.report.sha256,
      createHash('sha256').update(report.report.text).digest('hex')
    );
    assert.equal((await parsed(wake(seeded.projectDir))).attempted, 0);
    assert.deepEqual(await parsed(['schedule', 'inspect', ...bound, '--run', runId]), after);
    assert.deepEqual(await parsed(['run', 'report', ...bound, '--run', runId]), report);
    assert.equal((await readFile(receipts, 'utf8')).split('\n').filter(Boolean).length, 3);
    assert.deepEqual(
      (await files(seeded.projectDir)).filter((name) =>
        /\.(?:sqlite3?|db)(?:-wal|-shm)?$/.test(name)
      ),
      []
    );
  }
);

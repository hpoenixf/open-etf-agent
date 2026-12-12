import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import test from 'node:test';
import pg from 'pg';
import { POSTGRES_SCOPE_LOCK } from '../src/postgres-owner-scope.mjs';
import { runResearchCli } from '../src/research-cli.mjs';
import { inspectResearchCapacity, inspectResearchTask } from '../src/research-project.mjs';

const pgUrl = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const sourceText = 'The synthetic index has one entry.\n';
const finalText = 'Read the original source.';
const degradedText = 'The synthetic index has one entry. Unverified calculation [C1].';
const keyName = 'CLI_ARTIFACT_FIXTURE_TOKEN';
const providerUrl = 'https://cli-fixture.invalid/v1/chat/completions';
const settings = { skip: !pgUrl && 'requires disposable PostgreSQL', timeout: 35000 };
const hash = (text) => createHash('sha256').update(text).digest('hex');
const answer = (text) => choice({ content: text }, 'stop');
const choice = (fields, finish_reason) =>
  Response.json({ choices: [{ message: { role: 'assistant', ...fields }, finish_reason }] });
const call = (name, args) =>
  choice(
    {
      tool_calls: [
        { type: 'function', id: name, function: { name, arguments: JSON.stringify(args) } }
      ]
    },
    'tool_calls'
  );

async function lockInProcess(t, key) {
  const proc = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import pg from 'pg';
       import { once } from 'node:events';
       const db = new pg.Client({ connectionString: process.env.OPEN_ETF_TEST_POSTGRES_URL });
       try {
         await db.connect();
         await db.query('BEGIN');
         await db.query(${JSON.stringify(POSTGRES_SCOPE_LOCK)}, [process.argv[1]]);
         process.send((await db.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
         await once(process, 'message');
         await db.query('ROLLBACK');
       } finally {
         await db.end();
         process.disconnect();
       }`,
      '--',
      key
    ],
    { stdio: ['ignore', 'ignore', 'inherit', 'ipc'], env: { OPEN_ETF_TEST_POSTGRES_URL: pgUrl } }
  );
  const done = once(proc, 'exit');
  t.after(async () => {
    if (proc.connected) {
      proc.kill();
      await done;
    }
  });
  const [pid] = await Promise.race([
    once(proc, 'message'),
    done.then(() => assert.fail('fixture lock holder exited before readiness')),
    delay(3000, [], { ref: false })
  ]);
  assert.ok(Number.isSafeInteger(pid));
  return {
    pid,
    async release() {
      if (proc.connected) proc.send('release');
      assert.equal((await done)[0], 0);
    }
  };
}

const project = (...args) => ['--project', ...args];
async function cli(args) {
  let stdout = '',
    stderr = '';
  assert.equal(
    await runResearchCli(args, {
      stdout: { write: (value) => (stdout += value) },
      stderr: { write: (value) => (stderr += value) }
    }),
    0,
    stderr
  );
  return JSON.parse(stdout);
}

async function fixture(t) {
  const root = resolve('test-output');
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, 'pg-cli-artifact-'));
  const projectDir = join(directory, 'project');
  const env = {
    OPEN_ETF_AGENT_RUNTIME_STORE: 'postgres',
    OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: pgUrl,
    [keyName]: 'only-a-fixture-placeholder'
  };
  const old = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(async () => {
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(directory, { recursive: true, force: true });
  });
  const configPath = join(directory, 'approved-fixture-config.json');
  await writeFile(
    configPath,
    JSON.stringify({
      schemaVersion: 'research-project@1',
      gateway: {
        mode: 'live',
        provider: 'fixture-compatible-adapter',
        endpoint: providerUrl,
        model: 'synthetic-only',
        protocol: 'chat-completions',
        apiKeyEnv: keyName
      },
      capabilities: ['report']
    })
  );
  const question = join(directory, 'question.txt'),
    files = join(directory, 'files.json'),
    source = join(directory, 'source.md');
  await writeFile(question, 'Read the original synthetic source and save a report.');
  await writeFile(source, sourceText);
  await writeFile(files, JSON.stringify([source]));
  const work = (run) => project(projectDir, '--run', run);
  await cli(['project', 'init', ...project(projectDir, '--config', configPath)]);
  const { manifestSha256: manifest } = await cli([
    'source',
    'import',
    ...project(projectDir, '--files', files)
  ]);
  const submitArgs = [
    'run',
    'submit',
    ...work('target'),
    '--question',
    question,
    '--manifest',
    manifest,
    '--report-delivery',
    'artifact-required@1'
  ];
  const approved = ['--approve-provider', '--approve-data', '--approve-cost'];
  return {
    projectDir,
    work,
    submitArgs,
    approved,
    async submit(run) {
      const args = [...submitArgs];
      args[args.indexOf('--run') + 1] = run;
      return cli([...args, ...approved]);
    },
    async cold(args, expected = 0) {
      const guard =
        'data:text/javascript,' +
        encodeURIComponent(
          'globalThis.fetch=()=>{process.exit(92)};' + 'Atomics.wait=()=>{process.exit(91)};'
        );
      try {
        const result = await promisify(execFile)(
          process.execPath,
          ['--import', guard, 'src/research-cli.mjs', ...args],
          { env, encoding: 'utf8', timeout: 13500 }
        );
        assert.equal(expected, 0);
        return JSON.parse(result.stdout);
      } catch (error) {
        if (expected !== 0) {
          assert.equal(error.code, expected, error.stderr);
          return JSON.parse(error.stderr);
        }
        throw error;
      }
    }
  };
}

for (const mode of [
  'complete',
  'without artifact',
  'citation-degraded',
  'unknown rolled-back publication acknowledgement',
  'unknown committed publication acknowledgement',
  'unknown model outcome'
]) {
  test(`native research CLI artifact contract: ${mode}`, settings, async (t) => {
    const f = await fixture(t);
    const bridge = t.mock.method(Atomics, 'wait', () =>
      assert.fail('synchronous PostgreSQL bridge was used by the selected CLI')
    );
    let providerCalls = 0;
    t.mock.method(globalThis, 'fetch', async (url, request) => {
      assert.equal(String(url), providerUrl);
      providerCalls++;
      const messages = JSON.parse(request.body).messages;
      assert.ok(messages.some(({ content }) => content?.includes('report artifact is required')));
      if (mode === 'unknown model outcome') throw new Error('synthetic lost transport outcome');
      if (mode === 'without artifact') return answer(finalText);
      const tools = messages
        .filter((m) => m.role === 'tool')
        .map((m) => JSON.parse(m.content).value);
      if (!tools.length)
        return call('read_page', { documentId: 'text:' + hash(sourceText), page: 1 });
      if (tools.length === 1)
        return call('save_report', {
          text:
            mode === 'citation-degraded'
              ? degradedText
              : '# Verified report\n\nOriginal entry [1].',
          sourceIds: [tools[0].sourceId]
        });
      assert.notEqual(mode, 'citation-degraded', 'degradation must not ask the model again');
      return answer(finalText);
    });
    assert.deepEqual(await f.cold(f.submitArgs, 1), {
      error: 'PROJECT_LIVE_APPROVAL_REQUIRED',
      hint: 'See help and verify the named operation inputs.'
    });
    const initial = await f.submit('independent');
    await f.submit('target');
    const lockKey = '-' + randomBytes(7).readUIntBE(0, 6);
    const holder = mode === 'complete' ? await lockInProcess(t, lockKey) : undefined;
    const observer = holder ? new pg.Client({ connectionString: pgUrl }) : undefined;
    const ackMissing = mode.startsWith('unknown ') && mode.includes('publication');
    const publicationCommitted = mode === 'unknown committed publication acknowledgement';
    let insertions = 0,
      absentAcks = 0;
    const publishing = new WeakSet();
    const query = pg.Client.prototype.query;
    try {
      await observer?.connect();
      t.mock.method(pg.Client.prototype, 'query', function (sql, ...args) {
        if (typeof sql === 'string' && sql.startsWith('INSERT INTO publication_versions(')) {
          insertions++;
          if (ackMissing) publishing.add(this);
          if (holder)
            return query
              .call(this, POSTGRES_SCOPE_LOCK, [lockKey])
              .then(() => query.call(this, sql, ...args));
        }
        if (sql === 'COMMIT' && publishing.delete(this)) {
          absentAcks++;
          return query
            .call(this, publicationCommitted ? 'COMMIT' : 'ROLLBACK', ...args)
            .then(() => {
              throw new Error('synthetic unknown publication acknowledgement');
            });
        }
        return query.call(this, sql, ...args);
      });
      const result = cli(['run', 'work', ...f.work('target')]).then(
        (value) => ({ value }),
        (error) => ({ error })
      );
      if (holder) {
        const blocked = async () =>
          (
            await observer.query(
              'SELECT EXISTS(SELECT FROM pg_locks WHERE NOT granted AND $1=ANY(pg_blocking_pids(pid))) AS blocked',
              [holder.pid]
            )
          ).rows[0].blocked;
        try {
          const deadline = Date.now() + 3000;
          while (!(await blocked())) {
            assert.ok(Date.now() < deadline, 'actual CLI publication did not wait on PostgreSQL');
            await delay(20);
          }
          assert.deepEqual(await cli(['run', 'inspect', ...f.work('independent')]), initial);
          assert.ok(
            await blocked(),
            'an unrelated CLI inspection completed before PG lock release'
          );
        } finally {
          await holder.release();
        }
      }
      const { value: worked, error } = await result;
      if (error) throw error;
      const task = { projectDir: f.projectDir, runId: 'target' };
      const { run } = await inspectResearchTask(task);
      const ledger = await inspectResearchCapacity(task);
      const expected =
        mode === 'complete' || ackMissing
          ? { calls: 3, tools: 2 }
          : mode === 'citation-degraded'
            ? { calls: 2, tools: 1 }
            : { calls: 1, tools: 0 };
      const unknown = mode === 'unknown model outcome';
      assert.equal(run.status, mode === 'complete' ? 'completed' : 'failed');
      assert.equal(
        run.snapshot.code,
        mode === 'complete'
          ? null
          : unknown
            ? 'EXECUTION_FAILED'
            : ackMissing
              ? 'POSTGRES_ACK_UNKNOWN'
              : 'REPORT_ARTIFACT_REQUIRED'
      );
      assert.equal(providerCalls, expected.calls);
      assert.deepEqual(run.rootUsage, { model: expected.calls, tool: expected.tools });
      assert.deepEqual(
        ledger.requests.map(({ modelOrdinal, state }) => [modelOrdinal, state]),
        Array.from({ length: expected.calls }, (_, i) => [i + 1, unknown ? 'unknown' : 'completed'])
      );
      assert.equal(insertions, unknown ? 0 : 1, 'never retry an uncertain write');
      assert.equal(absentAcks, ackMissing ? 1 : 0);
      if ((!ackMissing && !unknown) || publicationCommitted) {
        assert.equal(worked.output.publicationStatus, 'published');
        assert.equal(worked.output.publication.receipt.revision, 1);
        assert.equal(
          worked.output.publication.content.text,
          mode === 'citation-degraded' ? degradedText : finalText
        );
      }
      if (mode === 'complete' || ackMissing)
        assert.equal(worked.output.report.sha256, hash(worked.output.report.text));
      else {
        assert.equal(worked.output.report, null);
        if (mode === 'citation-degraded') {
          assert.equal(worked.output.kind, 'degraded-answer');
          assert.equal(worked.output.answer.markers[0].status, 'unverified');
        }
      }
      if (ackMissing || unknown) assert.equal(run.snapshot.publication, undefined);
      if (unknown) assert.equal(run.snapshot.gatewayOutcome, 'unknown');
      if (publicationCommitted) {
        // The original scope may expose readable bytes, but no same-fence
        // first-write witness can promote this artifact contract to success.
        const cold = await f.cold(['run', 'work', ...f.work('target')], 1);
        assert.equal(cold.error, 'PUBLICATION_IDENTITY_UNAVAILABLE');
        assert.deepEqual(await f.cold(['run', 'report', ...f.work('target')]), worked.output);
      } else assert.deepEqual(await f.cold(['run', 'work', ...f.work('target')]), worked);
      assert.deepEqual(await inspectResearchCapacity(task), ledger);
      assert.equal(insertions, unknown ? 0 : 1);
      assert.equal(bridge.mock.callCount(), 0);
      assert.equal(
        (await readFile(join(f.projectDir, 'project.json'), 'utf8')).includes(pgUrl),
        false
      );
    } finally {
      await observer?.end();
    }
  });
}

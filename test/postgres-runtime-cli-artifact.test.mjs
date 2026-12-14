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
import { POSTGRES_SCOPE_LOCK } from '../src/postgres/owner-scope.mts';
import { runResearchCli } from '../src/research-project/cli.mts';
import { inspectResearchCapacity, inspectResearchTask } from '../src/research-project/project.mts';

const pgUrl = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const sourceText = 'The synthetic index has one entry.\n';
const localPdf = JSON.parse(await readFile(new URL('../fixtures/local-pdf.json', import.meta.url)));
const pdfBytes = Buffer.from(localPdf.documents.text.base64, 'base64');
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

async function fixture(t, { allowedTools, requireArtifact = true, pdf = false } = {}) {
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
      capabilities: pdf ? ['report', 'pdf'] : ['report'],
      ...(allowedTools ? { allowedTools } : {})
    })
  );
  const question = join(directory, 'question.txt'),
    files = join(directory, 'files.json'),
    source = join(directory, pdf ? 'source.pdf' : 'source.md');
  await writeFile(question, 'Read the original synthetic source and save a report.');
  await writeFile(source, pdf ? pdfBytes : sourceText);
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
    ...(requireArtifact ? ['--report-delivery', 'artifact-required@1'] : [])
  ];
  const approved = ['--approve-provider', '--approve-data', '--approve-cost'];
  return {
    projectDir,
    async importOtherSource(text) {
      const foreign = join(directory, 'other.md');
      await writeFile(foreign, text);
      await writeFile(files, JSON.stringify([foreign]));
      return cli(['source', 'import', ...project(projectDir, '--files', files)]);
    },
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

const explicit = ['read_page', 'save_report'];
function assertExplicitRequest(body) {
  assert.deepEqual(body.tools.map((entry) => entry.function.name).sort(), explicit);
}
async function coldLedger(f, runId, worked, expected) {
  const task = { projectDir: f.projectDir, runId };
  const ledger = await inspectResearchCapacity(task);
  assert.deepEqual(
    ledger.requests.map(({ modelOrdinal, state, localRelease }) => [
      modelOrdinal,
      state,
      Boolean(localRelease)
    ]),
    expected.map((state, i) => [i + 1, state, false])
  );
  assert.deepEqual(await f.cold(['run', 'work', ...f.work(runId)]), worked);
  assert.deepEqual(await inspectResearchCapacity(task), ledger);
}

test(
  'native narrow tool allowlist preserves published source and leaves another request responsive under PostgreSQL lock',
  settings,
  async (t) => {
    const f = await fixture(t, { allowedTools: explicit, requireArtifact: false });
    const bridge = t.mock.method(Atomics, 'wait', () =>
      assert.fail('approved tool allowlist used sync PostgreSQL bridge')
    );
    // Storage eligibility cannot replace explicit provider, data and cost consent.
    assert.equal((await f.cold(f.submitArgs, 1)).error, 'PROJECT_LIVE_APPROVAL_REQUIRED');
    const original = await f.submit('independent');
    await f.submit('target');
    const lockKey = '-' + randomBytes(6).readUIntBE(0, 6);
    const holder = await lockInProcess(t, lockKey);
    const observer = new pg.Client({ connectionString: pgUrl });
    const bodyText = '# Report\n\nThe synthetic index has one entry [1].';
    let calls = 0,
      publications = 0;
    t.mock.method(globalThis, 'fetch', async (url, request) => {
      assert.equal(String(url), providerUrl);
      const body = JSON.parse(request.body);
      assertExplicitRequest(body);
      calls++;
      const history = body.messages
        .filter((m) => m.role === 'tool')
        .map((m) => JSON.parse(m.content).value);
      if (!history.length)
        return call('read_page', { documentId: 'text:' + hash(sourceText), page: 1 });
      if (history.length === 1)
        return call('save_report', { text: bodyText, sourceIds: [history[0].sourceId] });
      return answer(finalText);
    });
    await observer.connect();
    try {
      const query = pg.Client.prototype.query;
      t.mock.method(pg.Client.prototype, 'query', function (sql, ...args) {
        if (typeof sql === 'string' && sql.startsWith('INSERT INTO publication_versions(')) {
          publications++;
          return query
            .call(this, POSTGRES_SCOPE_LOCK, [lockKey])
            .then(() => query.call(this, sql, ...args));
        }
        return query.call(this, sql, ...args);
      });
      const running = cli(['run', 'work', ...f.work('target')]).then(
        (value) => ({ value }),
        (error) => ({ error })
      );
      const blocked = async () =>
        (
          await observer.query(
            'SELECT EXISTS(SELECT FROM pg_locks WHERE NOT granted AND $1=ANY(pg_blocking_pids(pid))) AS blocked',
            [holder.pid]
          )
        ).rows[0].blocked;
      try {
        const start = performance.now();
        while (!(await blocked())) {
          assert.ok(
            performance.now() - start < 3500,
            'explicit list did not enter the native INSERT'
          );
          const early = await Promise.race([running, delay(20)]);
          if (early?.error) throw early.error;
          assert.equal(early, undefined, 'Worker settled before locked INSERT');
        }
        assert.deepEqual(await cli(['run', 'inspect', ...f.work('independent')]), original);
        assert.ok(await blocked());
      } finally {
        await holder.release();
      }
      const { value: worked, error } = await running;
      if (error) throw error;
      assert.equal(worked.run.status, 'completed', JSON.stringify(worked));
      assert.deepEqual(worked.run.rootUsage, { model: 3, tool: 2 });
      assert.equal(worked.output.publication.receipt.revision, 1);
      const savedText = worked.output.report.text;
      assert.ok(savedText.startsWith(bodyText + '\n\n## Acquired sources\n'));
      assert.ok(savedText.includes('physical page 1; SHA-256 ' + hash(sourceText)));
      assert.equal(worked.output.report.sha256, hash(savedText));
      const { run } = await inspectResearchTask({ projectDir: f.projectDir, runId: 'target' });
      assert.deepEqual(run.definition.config.allowedTools, explicit);
      assert.deepEqual(run.definition.config.allowedDocuments, ['text:' + hash(sourceText)]);
      await coldLedger(f, 'target', worked, ['completed', 'completed', 'completed']);
    } finally {
      await observer.end();
    }
    assert.equal(calls, 3);
    assert.equal(publications, 1);
    assert.equal(bridge.mock.callCount(), 0);
  }
);

for (const mode of [
  'excluded tool',
  'unselected source',
  'operator cancellation',
  'unknown model'
]) {
  test(`native allowlist keeps the original boundary: ${mode}`, settings, async (t) => {
    const f = await fixture(t, { allowedTools: explicit, requireArtifact: false });
    const foreignText = 'An unselected synthetic source must remain unavailable.\n';
    if (mode === 'unselected source') await f.importOtherSource(foreignText);
    await f.submit('target');
    const bridge = t.mock.method(Atomics, 'wait', () =>
      assert.fail('approved tool allowlist used sync PostgreSQL bridge')
    );
    const started = Promise.withResolvers(),
      release = Promise.withResolvers();
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async (url, request) => {
      assert.equal(String(url), providerUrl);
      const body = JSON.parse(request.body);
      assertExplicitRequest(body);
      assert.ok(!request.body.includes(foreignText.trim()));
      calls++;
      if (mode === 'operator cancellation') {
        started.resolve();
        await release.promise;
        throw new Error('synthetic late uncertain provider outcome');
      }
      if (mode === 'unknown model') throw new Error('synthetic unknown provider outcome');
      if (calls > 1) return answer('No verified report.');
      return mode === 'excluded tool'
        ? call('read_result', { resultRef: 'result:sha256:' + 'a'.repeat(64) })
        : call('read_page', { documentId: 'text:' + hash(foreignText), page: 1 });
    });
    const operation = cli(['run', 'work', ...f.work('target')]).then(
      (value) => ({ value }),
      (error) => ({ error })
    );
    if (mode === 'operator cancellation') {
      try {
        await Promise.race([
          started.promise,
          operation.then(({ error }) => {
            throw error ?? new Error('Worker did not start');
          })
        ]);
        const cancelled = await cli(['run', 'cancel', ...f.work('target')]);
        assert.equal(cancelled.run.status, 'cancelled');
      } finally {
        release.resolve();
      }
    }
    const { value: worked, error } = await operation;
    if (error) throw error;
    const { run } = await inspectResearchTask({ projectDir: f.projectDir, runId: 'target' });
    assert.deepEqual(run.definition.config.allowedTools, explicit);
    assert.deepEqual(run.definition.config.allowedDocuments, ['text:' + hash(sourceText)]);
    assert.equal(worked.output.report, null);
    if (mode === 'operator cancellation' || mode === 'unknown model') {
      assert.equal(run.status, mode === 'operator cancellation' ? 'cancelled' : 'failed');
      assert.equal(run.snapshot.gatewayOutcome, 'unknown');
      assert.deepEqual(run.rootUsage, { model: 1, tool: 0 });
      assert.equal(calls, 1);
      await coldLedger(f, 'target', worked, ['unknown']);
    } else {
      const [rejected] = run.snapshot.messages.filter((m) => m.role === 'tool');
      assert.ok(rejected);
      assert.notEqual(rejected.result.status, 'succeeded');
      assert.equal(rejected.result.value ?? null, null);
      if (mode === 'excluded tool') {
        assert.equal(rejected.result.dispatched, false);
        assert.equal(run.rootUsage.tool, 0);
      }
      await coldLedger(
        f,
        'target',
        worked,
        Array.from({ length: calls }, () => 'completed')
      );
    }
    assert.equal(bridge.mock.callCount(), 0);
  });
}

const pdfTools = ['read_pdf_page', 'save_report'];
const targetPdf = { pdf: true, allowedTools: pdfTools };
const holdPdfPublication =
  'SELECT EXISTS(SELECT FROM pg_locks WHERE NOT granted AND $1=ANY(pg_blocking_pids(pid))) AS blocked';

test(
  'approved live PDF CLI uses native heartbeat and first publication under lock, with an exact cold original',
  settings,
  async (t) => {
    const f = await fixture(t, targetPdf);
    const bridge = t.mock.method(Atomics, 'wait', () =>
      assert.fail('approved local PDF attempted synchronous PostgreSQL')
    );
    assert.equal((await f.cold(f.submitArgs, 1)).error, 'PROJECT_LIVE_APPROVAL_REQUIRED');
    const independent = await f.submit('independent');
    await f.submit('target');
    const task = { projectDir: f.projectDir, runId: 'target' };
    const lockKey = '-' + randomBytes(6).readUIntBE(0, 6);
    const holder = await lockInProcess(t, lockKey);
    const observer = new pg.Client({ connectionString: pgUrl });
    await observer.connect();
    const initial = Promise.withResolvers(),
      resume = Promise.withResolvers();
    let providerCalls = 0,
      publications = 0;
    t.mock.method(globalThis, 'fetch', async (url, req) => {
      assert.equal(String(url), providerUrl);
      const request = JSON.parse(req.body);
      assert.deepEqual(request.tools.map(({ function: tool }) => tool.name).sort(), pdfTools);
      providerCalls++;
      const prior = request.messages
        .filter((m) => m.role === 'tool')
        .map((m) => JSON.parse(m.content).value);
      if (!prior.length) {
        initial.resolve();
        await resume.promise;
        return call('read_pdf_page', { page: 3 });
      }
      if (prior.length === 1) {
        assert.equal(prior[0].page, 3);
        assert.match(prior[0].text, /Physical page three/);
        return call('save_report', {
          text: '# Original local PDF\n\n' + prior[0].text.trim() + ' [1]',
          sourceIds: [prior[0].sourceId]
        });
      }
      return answer(finalText);
    });
    const query = pg.Client.prototype.query;
    t.mock.method(pg.Client.prototype, 'query', function (sql, ...args) {
      if (typeof sql === 'string' && sql.startsWith('INSERT INTO publication_versions(')) {
        publications++;
        return query
          .call(this, POSTGRES_SCOPE_LOCK, [lockKey])
          .then(() => query.call(this, sql, ...args));
      }
      return query.call(this, sql, ...args);
    });
    const running = cli(['run', 'work', ...f.work('target')]).then(
      (value) => ({ value }),
      (error) => ({ error })
    );
    try {
      await Promise.race([
        initial.promise,
        running.then(({ error }) => {
          throw error ?? new Error('PDF did not reserve its original call');
        })
      ]);
      const original = (await inspectResearchTask(task)).run;
      assert.equal(original.snapshot.phase, 'model-reserved');
      let renewed;
      const expires = performance.now() + 14000;
      do {
        await delay(150);
        renewed = (await inspectResearchTask(task)).run;
        assert.ok(
          performance.now() < expires,
          'native lease heartbeat did not finish while the transport waited'
        );
      } while (renewed.leaseUntil <= original.leaseUntil);
      assert.equal(renewed.fence, original.fence);
      assert.deepEqual(renewed.rootUsage, { model: 1, tool: 0 });
      resume.resolve();
      const blocked = async () =>
        (await observer.query(holdPdfPublication, [holder.pid])).rows[0].blocked;
      const deadline = performance.now() + 4000;
      while (!(await blocked())) {
        assert.ok(
          performance.now() < deadline,
          'PDF publication did not reach the actual database lock'
        );
        await delay(25);
      }
      assert.deepEqual(await cli(['run', 'inspect', ...f.work('independent')]), independent);
      assert.equal((await inspectResearchTask(task)).run.status, 'active');
      assert.ok(
        await blocked(),
        'independent work completed before the PDF transaction lock released'
      );
    } finally {
      resume.resolve();
      try {
        await holder.release();
        await running;
      } finally {
        await observer.end();
      }
    }
    const { value: worked, error } = await running;
    if (error) throw error;
    assert.equal(worked.run.status, 'completed', JSON.stringify(worked));
    assert.deepEqual(worked.run.rootUsage, { model: 3, tool: 2 });
    assert.equal(worked.output.publication.receipt.revision, 1);
    assert.equal(worked.output.report.sha256, hash(worked.output.report.text));
    const [source] = worked.output.revision.sources;
    assert.equal(source.page, 3);
    assert.equal(source.pdf.originalSha256, hash(pdfBytes));
    assert.ok(worked.output.report.text.includes('original PDF SHA-256 ' + hash(pdfBytes)));
    const { run } = await inspectResearchTask(task);
    assert.deepEqual(run.definition.config.allowedDocuments, ['pdf:' + hash(pdfBytes)]);
    assert.deepEqual(run.definition.config.allowedTools, pdfTools);
    await coldLedger(f, 'target', worked, ['completed', 'completed', 'completed']);
    assert.equal(providerCalls, 3);
    assert.equal(publications, 1);
    assert.equal(bridge.mock.callCount(), 0);
  }
);

for (const cancel of [false, true]) {
  test(
    `approved live PDF CLI persists the original uncertain call without replay (${cancel ? 'cancelled' : 'failed'})`,
    settings,
    async (t) => {
      // No explicit list: exercise the ordinary non-Owner workbench/Project profile.
      const f = await fixture(t, { pdf: true });
      await f.submit('target');
      const bridge = t.mock.method(Atomics, 'wait', () =>
        assert.fail('default PDF project attempted synchronous PostgreSQL')
      );
      const began = Promise.withResolvers(),
        returnUnknown = Promise.withResolvers();
      let calls = 0;
      t.mock.method(globalThis, 'fetch', async (url, req) => {
        assert.equal(String(url), providerUrl);
        assert.deepEqual(
          JSON.parse(req.body)
            .tools.map(({ function: tool }) => tool.name)
            .sort(),
          ['read_pdf_page', 'read_result', 'save_report']
        );
        calls++;
        began.resolve();
        if (cancel) await returnUnknown.promise;
        throw new Error('synthetic unavailable provider outcome');
      });
      const running = cli(['run', 'work', ...f.work('target')]).then(
        (value) => ({ value }),
        (error) => ({ error })
      );
      if (cancel) {
        try {
          await Promise.race([
            began.promise,
            running.then(({ error }) => {
              throw error ?? new Error('PDF did not start before the operator action');
            })
          ]);
          assert.equal((await cli(['run', 'cancel', ...f.work('target')])).run.status, 'cancelled');
        } finally {
          returnUnknown.resolve();
        }
      }
      const { value: worked, error } = await running;
      if (error) throw error;
      assert.equal(worked.run.status, cancel ? 'cancelled' : 'failed');
      const { run } = await inspectResearchTask({ projectDir: f.projectDir, runId: 'target' });
      assert.equal(run.snapshot.gatewayOutcome, 'unknown');
      assert.equal(run.snapshot.publication, undefined);
      assert.equal(worked.output.report, null);
      assert.equal(worked.output.answer, null);
      assert.deepEqual(worked.run.rootUsage, { model: 1, tool: 0 });
      await coldLedger(f, 'target', worked, ['unknown']);
      assert.equal(calls, 1);
      assert.equal(bridge.mock.callCount(), 0);
    }
  );
}

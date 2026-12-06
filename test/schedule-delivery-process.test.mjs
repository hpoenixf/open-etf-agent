import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { databaseReady, fixture, definition } from './fixtures/schedule-delivery-harness.mjs';
const exec = promisify(execFile);
const entry = resolve('src/schedule-delivery/cli.mjs'),
  host = resolve('test/fixtures/schedule-delivery-host.mjs');
const pgTest = (name, fn) => test(name, { skip: !databaseReady }, fn);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function cliFixture(t) {
  const f = await fixture(t),
    artifacts = join(f.directory, 'fake-native'),
    clock = join(f.directory, 'clock.txt');
  await mkdir(artifacts);
  await writeFile(clock, String(f.clock()));
  const common = [
    '--workspace',
    f.workspaceId,
    '--journal',
    f.directory,
    '--conversation',
    'synthetic-conversation',
    '--namespace',
    f.namespace,
    '--driver',
    process.env.SCHEDULE_DELIVERY_TEST_DRIVER,
    '--host',
    host
  ];
  const env = {
    ...process.env,
    SCHEDULE_DELIVERY_DATABASE_URL: process.env.SCHEDULE_DELIVERY_TEST_DATABASE_URL,
    V127_FIXTURE_ARTIFACTS: artifacts,
    V127_FIXTURE_CLOCK: clock
  };
  const raw = (command, args = [], extra = {}) =>
    exec(process.execPath, [entry, command, ...common, ...args], {
      env: { ...env, ...extra },
      timeout: 15_000,
      maxBuffer: 1_000_000
    });
  const cli = async (command, args = [], extra = {}) =>
    JSON.parse((await raw(command, args, extra)).stdout);
  const setTime = async (value) => {
    f.setTime(value);
    await writeFile(clock, String(value));
  };
  const lines = async (name) => {
    try {
      return (await readFile(join(artifacts, name), 'utf8'))
        .trim()
        .split('\n')
        .filter(Boolean)
        .map(JSON.parse);
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  };
  async function create(id = 'one', emailEnabled = true) {
    const input = join(f.directory, 'create-' + id + '.json');
    await writeFile(
      input,
      JSON.stringify({ operation: 'create', taskId: id, definition: definition({ emailEnabled }) })
    );
    const draft = await cli('draft', ['--id', 'create-' + id, '--input', input]);
    const result = await cli('confirm', ['--id', draft.id, '--revision', draft.revision]);
    assert.equal(result.state, 'executed');
    return draft;
  }
  async function interrupted(mode) {
    const child = spawn(process.execPath, [entry, 'tick', ...common], {
      env: { ...env, V127_FIXTURE_INTERRUPT: mode },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let error = '';
    child.stderr.on('data', (chunk) => (error += chunk));
    const exited = new Promise((resolve) =>
      child.once('exit', (code, signal) => resolve({ code, signal }))
    );
    t.after(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    });
    const deadline = Date.now() + 10_000;
    for (;;) {
      try {
        const marker = JSON.parse(await readFile(join(artifacts, 'marker.json'), 'utf8'));
        if (marker.label === mode) break;
      } catch {}
      if (child.exitCode !== null || child.signalCode !== null)
        assert.fail('Worker exited before interruption point: ' + error);
      if (Date.now() > deadline) assert.fail('Worker never reached interruption point: ' + error);
      await delay(10);
    }
    child.kill('SIGKILL');
    assert.equal((await exited).signal, 'SIGKILL');
  }
  return { ...f, artifacts, env, common, cli, raw, setTime, lines, create, interrupted };
}
pgTest(
  'four independent CLI worker processes produce one report and one optional mail attempt',
  async (t) => {
    const f = await cliFixture(t);
    await f.create();
    await f.setTime(f.clock() + 60_000);
    await Promise.all(Array.from({ length: 4 }, () => f.cli('tick')));
    assert.equal((await f.lines('generations.jsonl')).length, 1);
    assert.equal((await f.lines('mail.jsonl')).length, 1);
    const history = await f.cli('history', ['--task', 'one']);
    assert.equal(history.occurrences.length, 1);
    assert.equal(history.occurrences[0].delivery.status, 'relay_accepted');
    assert.equal(history.occurrences[0].delivery.delivered, false);
    assert.deepEqual(
      (await f.cli('occurrence', ['--id', history.occurrences[0].occurrenceId])).report,
      history.occurrences[0].report
    );
  }
);
pgTest(
  'SIGKILL before native result persistence leaves generation unknown across fresh worker retries',
  async (t) => {
    const f = await cliFixture(t);
    await f.create();
    await f.setTime(f.clock() + 60_000);
    await f.interrupted('before-generation-receipt');
    await f.setTime(f.clock() + 2_000);
    await f.cli('tick');
    await f.cli('tick');
    const history = await f.cli('history', ['--task', 'one']);
    assert.equal(history.occurrences[0].status, 'generation_unknown');
    assert.equal(history.occurrences[0].report, null);
    assert.equal((await f.lines('generations.jsonl')).length, 1);
    assert.equal((await f.lines('mail.jsonl')).length, 0);
  }
);
pgTest(
  'SIGKILL after native result before queue commit adopts byte-identical proof without re-execution',
  async (t) => {
    const f = await cliFixture(t);
    await f.create();
    await f.setTime(f.clock() + 60_000);
    await f.interrupted('after-generation-receipt');
    const [generation] = await f.lines('generations.jsonl');
    const proof = JSON.parse(
      await readFile(join(f.artifacts, 'report-' + generation.occurrenceId + '.json'), 'utf8')
    );
    await f.setTime(f.clock() + 2_000);
    const recovered = await f.cli('tick');
    assert.equal(recovered.reconciled[0].status, 'generated');
    const occurrence = await f.cli('occurrence', ['--id', generation.occurrenceId]);
    assert.deepEqual(occurrence.report, proof.report);
    assert.equal((await f.lines('generations.jsonl')).length, 1);
    assert.equal((await f.lines('mail.jsonl')).length, 1);
    await f.cli('tick');
    assert.equal((await f.lines('mail.jsonl')).length, 1);
  }
);
pgTest(
  'SIGKILL after fake relay acceptance survives cancellation and resolves only from scoped callback',
  async (t) => {
    const f = await cliFixture(t);
    await f.create();
    await f.setTime(f.clock() + 60_000);
    await f.interrupted('after-mail-accept');
    const [attempt] = await f.lines('mail.jsonl');
    const input = join(f.directory, 'cancel.json');
    await writeFile(
      input,
      JSON.stringify({ operation: 'cancel', taskId: 'one', expectedRevision: 1 })
    );
    const draft = await f.cli('draft', ['--id', 'cancel-one', '--input', input]);
    await f.cli('confirm', ['--id', draft.id, '--revision', draft.revision]);
    await f.setTime(f.clock() + 2_000);
    await f.cli('tick');
    await f.cli('tick');
    let occurrence = await f.cli('occurrence', ['--id', attempt.occurrenceId]);
    assert.equal(occurrence.delivery.status, 'delivery_unknown');
    assert.equal(occurrence.cancelRequested, true);
    assert.equal((await f.lines('mail.jsonl')).length, 1);
    const receiptFile = join(f.directory, 'receipt.json');
    await writeFile(
      receiptFile,
      JSON.stringify({
        eventId: 'after-cancel-delivered',
        occurrenceId: attempt.occurrenceId,
        attemptToken: attempt.attemptToken,
        idempotencyKey: attempt.idempotencyKey,
        reportSha256: attempt.reportSha256,
        status: 'delivered',
        receiptId: 'fake-' + attempt.occurrenceId
      })
    );
    await f.cli('receipt', ['--input', receiptFile]);
    occurrence = await f.cli('occurrence', ['--id', attempt.occurrenceId]);
    assert.equal(occurrence.delivery.delivered, true);
    assert.equal(occurrence.report.text, attempt.text);
    assert.equal((await f.cli('inspect', ['--task', 'one'])).state, 'cancelled');
  }
);
pgTest(
  'actual PostgreSQL restart preserves task revision, full report and settlement across a new CLI',
  async (t) => {
    const cluster = process.env.SCHEDULE_DELIVERY_TEST_CLUSTER,
      bin = process.env.SCHEDULE_DELIVERY_TEST_PG_BIN;
    assert.match(cluster ?? '', /\/open-etf-v127\.[^/]+\/cluster$/);
    const f = await cliFixture(t);
    await f.create();
    await f.setTime(f.clock() + 60_000);
    await f.cli('tick');
    const before = await f.cli('history', ['--task', 'one']);
    await f.pool.end();
    await exec(
      join(bin, 'pg_ctl'),
      [
        '-D',
        cluster,
        '-l',
        join(dirname(cluster), 'postgres-restarted.log'),
        '-m',
        'fast',
        '-w',
        'restart'
      ],
      { timeout: 15_000 }
    );
    const after = await f.cli('history', ['--task', 'one']);
    assert.deepEqual(after, before);
    await f.cli('tick');
    assert.equal((await f.lines('generations.jsonl')).length, 1);
    assert.equal((await f.lines('mail.jsonl')).length, 1);
  }
);

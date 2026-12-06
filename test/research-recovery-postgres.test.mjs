import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { mkdtemp, readFile, readdir, rm, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { openSession } from '../src/session.mjs';
import { createSharedAdmission } from '../src/admission.mjs';
import { run, submitRun } from '../src/runtime.mjs';
import { PUBLICATION_BINDING } from '../src/publication.mjs';
import { RESEARCH_DELIVERY_BINDING, deliveryCanonical } from '../src/research-delivery-parts.mjs';
import { sha256 } from '../src/source.mjs';

const enabled =
  process.env.V124_TEST_ISOLATED === '1' &&
  Boolean(process.env.V124_TEST_DATABASE_URL && process.env.V124_TEST_ADMIN_URL);
const execute = promisify(execFile);
const worker = new URL('./fixtures/research-recovery-worker.mjs', import.meta.url).pathname;
const cli = new URL('../src/research-recovery-cli.mjs', import.meta.url).pathname;
const role = 'v124_runtime_fixture';
let admin;
const sql = async (path) =>
  (await readFile(new URL(path, import.meta.url), 'utf8'))
    .replace(/^\\set ON_ERROR_STOP on\r?\n/m, '')
    .replaceAll(':"runtime_role"', '"' + role + '"');
before(async () => {
  if (!enabled) return;
  for (const text of [process.env.V124_TEST_DATABASE_URL, process.env.V124_TEST_ADMIN_URL]) {
    const url = new URL(text);
    assert.equal(url.hostname, '127.0.0.1');
    assert.equal(url.pathname, '/v124_delivery_fixture');
  }
  admin = new pg.Client({ connectionString: process.env.V124_TEST_ADMIN_URL });
  await admin.connect();
  await admin.query(await sql('../scripts/deploy/postgres-runtime.sql'));
});
after(async () => {
  await admin?.end();
});

async function ensureMigration() {
  const { rows } = await admin.query(
    "SELECT to_regclass('open_etf_runtime.research_delivery_parts') AS present"
  );
  if (rows[0].present === null)
    await admin.query(await sql('../scripts/deploy/postgres-research-delivery.sql'));
}
async function temporary(t) {
  const directory = await mkdtemp(join(tmpdir(), 'v124-postgres-recovery-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}
const binding = (directory, namespace = 'session') => ({
  connectionString: process.env.V124_TEST_DATABASE_URL,
  workspace: 'recovery-' + sha256(directory),
  namespace
});
async function noLocalDatabase(directory) {
  const files = await readdir(directory, { recursive: true });
  assert.deepEqual(
    files.filter((path) => /(?:\.sqlite(?:-wal|-shm|-journal)?|admission\.sqlite)$/.test(path)),
    []
  );
}
function launch(directory, action, scenario = 'normal', pause = '') {
  const child = spawn(process.execPath, [worker, directory, action, scenario, pause], {
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const messages = [];
  let buffer = '',
    stderr = '';
  child.stdout.on('data', (bytes) => {
    buffer += bytes.toString();
    let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (line) messages.push(JSON.parse(line));
    }
  });
  child.stderr.on('data', (bytes) => {
    stderr += bytes.toString();
  });
  const exited = once(child, 'exit').then(([code, signal]) => ({ code, signal }));
  return {
    child,
    exited,
    async wait(kind) {
      for (let i = 0; i < 1500; i++) {
        const error = messages.find((value) => value.kind === 'error');
        if (error) throw new Error(error.code);
        const found = messages.find((value) => value.kind === kind);
        if (found) return found;
        if (child.exitCode !== null || child.signalCode)
          throw new Error(`Worker exited before ${kind}: ${stderr}`);
        await delay(10);
      }
      throw new Error('Isolated worker did not reach barrier');
    },
    async stop() {
      if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
      return exited;
    }
  };
}
async function processRun(
  directory,
  action,
  scenario = 'normal',
  kind = action === 'submit' ? 'submitted' : action === 'inspect' ? 'observed' : 'completed'
) {
  const child = launch(directory, action, scenario);
  try {
    const value = await child.wait(kind);
    assert.equal((await child.exited).code, 0);
    return value;
  } finally {
    await child.stop();
  }
}
async function killAt(directory, scenario, pause) {
  const child = launch(directory, 'work', scenario, pause);
  try {
    const barrier = await child.wait('barrier');
    assert.equal((await child.stop()).signal, 'SIGKILL');
    await delay(1100);
    return barrier;
  } finally {
    await child.stop();
  }
}
async function command(projectDir, ...args) {
  const result = await execute(process.execPath, [cli, ...args, '--project', projectDir], {
    maxBuffer: 8 * 1024 * 1024,
    env: {
      ...process.env,
      OPEN_ETF_AGENT_RUNTIME_STORE: 'postgres',
      OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: process.env.V124_TEST_DATABASE_URL
    }
  });
  assert.equal(result.stderr, '');
  return JSON.parse(result.stdout);
}

test(
  'ordinary schema v1 remains usable; additive migration preserves the original Run, Publication and Admission history',
  { skip: !enabled },
  async (t) => {
    const directory = await temporary(t),
      runId = 'ordinary-before-migration';
    await mkdir(join(directory, 'outputs'));
    let store = await openSession({
      directory: join(directory, 'session'),
      postgres: binding(directory)
    });
    let admission = await createSharedAdmission({
      directory: join(directory, 'admission'),
      routeId: 'legacy',
      postgres: binding(directory, 'admission')
    });
    const gateway = admission.wrap(
      {
        mode: 'fixture',
        async next() {
          return {
            kind: 'final',
            text: 'Original v1 bytes survive the optional delivery migration. 原文不变。'
          };
        }
      },
      { session: store, runId }
    );
    const options = {
      question: 'Synthetic original schema v1 task.',
      gateway,
      publication: true,
      allowedTools: [],
      outputRoot: join(directory, 'outputs'),
      durable: {
        store,
        runId,
        grantId: 'legacy-fixture',
        bindings: {
          gateway: {
            mode: 'fixture',
            provider: 'local',
            protocol: 'fixture@1',
            model: 'legacy',
            version: '1'
          },
          plugins: [],
          adapters: [PUBLICATION_BINDING]
        }
      }
    };
    t.after(() => {
      admission?.close();
      store?.close();
    });
    await submitRun(options);
    const completed = await run(options);
    assert.equal(completed.status, 'completed');
    const before = {
      run: store.inspect(runId),
      publication: store.publication(runId),
      tickets: admission.snapshot().requests
    };
    assert.deepEqual(before.run.rootUsage, { model: 1, tool: 0 });
    assert.equal(before.tickets.length, 1);
    const blocked = {
      ...options,
      durable: {
        ...options.durable,
        runId: 'requires-addon',
        bindings: {
          ...options.durable.bindings,
          adapters: [PUBLICATION_BINDING, RESEARCH_DELIVERY_BINDING]
        }
      }
    };
    await assert.rejects(submitRun(blocked), { code: 'DELIVERY_SCHEMA_NOT_INSTALLED' });
    assert.deepEqual(admission.snapshot().requests, before.tickets);
    admission.close();
    store.close();

    await admin.query(await sql('../scripts/deploy/postgres-research-delivery.sql'));
    store = await openSession({
      directory: join(directory, 'session'),
      readOnly: true,
      postgres: binding(directory)
    });
    admission = await createSharedAdmission({
      directory: join(directory, 'admission'),
      routeId: 'legacy',
      readOnly: true,
      postgres: binding(directory, 'admission')
    });
    assert.equal(
      deliveryCanonical({
        run: store.inspect(runId),
        publication: store.publication(runId),
        tickets: admission.snapshot().requests
      }),
      deliveryCanonical(before)
    );
    assert.deepEqual(store.researchDeliveryParts(runId), []);
    admission.close();
    store.close();
    await admin.query(
      'REVOKE INSERT ON open_etf_runtime.research_delivery_parts FROM v124_runtime_fixture'
    );
    store = await openSession({
      directory: join(directory, 'session'),
      postgres: binding(directory)
    });
    try {
      assert.equal(deliveryCanonical(store.inspect(runId)), deliveryCanonical(before.run));
      await assert.rejects(submitRun({ ...blocked, durable: { ...blocked.durable, store } }), {
        code: 'DELIVERY_SCHEMA_NOT_INSTALLED'
      });
    } finally {
      store.close();
    }
    await admin.query(
      'GRANT INSERT ON open_etf_runtime.research_delivery_parts TO v124_runtime_fixture'
    );
    await assert.rejects(
      admin.query(await sql('../scripts/deploy/postgres-research-delivery.sql')),
      { code: '42P07' }
    );
    await admin.query('ROLLBACK');
    const runtime = new pg.Client({ connectionString: process.env.V124_TEST_DATABASE_URL });
    await runtime.connect();
    try {
      await assert.rejects(
        runtime.query('CREATE TABLE open_etf_runtime.unapproved_ddl (id integer)'),
        { code: '42501' }
      );
      for (const statement of [
        'UPDATE open_etf_runtime.research_delivery_parts SET fact=fact',
        'DELETE FROM open_etf_runtime.research_delivery_parts',
        'TRUNCATE open_etf_runtime.research_delivery_parts'
      ])
        await assert.rejects(runtime.query(statement), { code: '42501' });
    } finally {
      await runtime.end();
    }
    store = await openSession({
      directory: join(directory, 'session'),
      readOnly: true,
      postgres: binding(directory)
    });
    try {
      assert.equal(deliveryCanonical(store.inspect(runId)), deliveryCanonical(before.run));
    } finally {
      store.close();
    }
    await noLocalDatabase(directory);
  }
);

test(
  'PostgreSQL SIGKILL after committed section reconciles in a new PID with exact PDF/chart bytes and no prior debit replay',
  { skip: !enabled },
  async (t) => {
    await ensureMigration();
    const directory = await temporary(t);
    await processRun(directory, 'submit');
    const stopped = await killAt(directory, 'normal', 'part-committed');
    const before = await processRun(directory, 'inspect');
    assert.equal(before.run.snapshot.phase, 'tool-dispatched');
    assert.equal(before.parts.length, 1);
    const first = Buffer.from(deliveryCanonical(before.parts[0]));
    assert.deepEqual(
      before.parts[0].content.citations.map((value) => value.source.page),
      [1, 3]
    );
    assert.equal(before.parts[0].content.charts[0].value.view.chart, 'bar');
    const completed = await processRun(directory, 'resume');
    assert.notEqual(completed.pid, stopped.pid);
    assert.equal(completed.result.run.status, 'completed');
    assert.ok(Buffer.from(deliveryCanonical(completed.parts[0])).equals(first));
    assert.deepEqual(
      completed.parts.map((value) => value.receipt.ordinal),
      [1, 2]
    );
    assert.equal(completed.parts[1].receipt.previousHash, completed.parts[0].receipt.chainHash);
    assert.deepEqual(completed.result.run.rootUsage, { model: 8, tool: 7 });
    assert.equal(completed.tickets.length, 8);
    assert.deepEqual(completed.tickets.slice(0, before.tickets.length), before.tickets);
    const attempts = await readFile(join(directory, 'model-attempts.jsonl'));
    const cold = await processRun(directory, 'resume', 'normal', 'refused');
    assert.equal(cold.policy.reason, 'already-terminal');
    assert.deepEqual(cold.parts, completed.parts);
    assert.deepEqual(cold.run.rootUsage, completed.result.run.rootUsage);
    assert.ok((await readFile(join(directory, 'model-attempts.jsonl'))).equals(attempts));
    const foreign = await openSession({
      directory: join(directory, 'foreign'),
      postgres: { ...binding(directory), workspace: 'another-workspace' }
    });
    try {
      assert.throws(() => foreign.researchDeliveryParts(before.run.runId), { code: 'UNKNOWN_RUN' });
    } finally {
      foreign.close();
    }
    await noLocalDatabase(directory);
  }
);

test(
  'PostgreSQL killed in-flight model keeps its ticket, debit and first section through repeated cold recovery with zero resend',
  { skip: !enabled },
  async (t) => {
    await ensureMigration();
    const directory = await temporary(t);
    await processRun(directory, 'submit', 'pending');
    await killAt(directory, 'pending', '');
    const before = await processRun(directory, 'inspect', 'pending');
    assert.equal(before.run.snapshot.phase, 'model-reserved');
    assert.equal(before.parts.length, 1);
    assert.equal(before.tickets.at(-1).state, 'dispatched');
    const attempts = await readFile(join(directory, 'model-attempts.jsonl'));
    for (let i = 0; i < 2; i++) {
      const cold = await processRun(directory, 'resume', 'pending', 'refused');
      assert.equal(cold.policy.reason, 'model-outcome-unknown');
      assert.deepEqual(cold.parts, before.parts);
      assert.deepEqual(cold.run.rootUsage, before.run.rootUsage);
      assert.deepEqual(cold.tickets, before.tickets);
    }
    assert.ok((await readFile(join(directory, 'model-attempts.jsonl'))).equals(attempts));
    await noLocalDatabase(directory);
  }
);

test(
  'public Project CLI reads and resumes ordered delivery through the selected PostgreSQL scope without local fallback',
  { skip: !enabled },
  async (t) => {
    await ensureMigration();
    const projectDir = join(await temporary(t), 'project');
    const initialized = await command(projectDir, 'demo', 'init');
    const first = await command(projectDir, 'demo', 'work', '--stop-after-part', '1');
    assert.equal(first.workerStatus, 'interrupted');
    const partial = await command(projectDir, 'output', '--run', initialized.runId);
    assert.equal(partial.output.kind, 'partial-answer');
    const prefix = deliveryCanonical(partial.delivery.parts);
    const second = await command(projectDir, 'demo', 'resume');
    assert.equal(second.recovery.status, 'completed');
    assert.equal(deliveryCanonical(second.delivery.parts.slice(0, 1)), prefix);
    const output = await command(projectDir, 'output', '--run', initialized.runId);
    assert.equal(output.output.publicationStatus, 'published');
    assert.deepEqual(output.recovery.usage, { model: 7, tool: 6 });
    assert.equal(output.capacity.requests.length, 7);
    assert.equal((await command(projectDir, 'demo', 'resume')).resumed, false);
    await noLocalDatabase(projectDir);
  }
);

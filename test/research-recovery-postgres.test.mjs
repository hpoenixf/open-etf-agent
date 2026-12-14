import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { mkdtemp, readFile, readdir, rm, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { openSession } from '../src/session/owner.mts';
import { createSharedAdmission } from '../src/admission/owner.mts';
import { run, submitRun } from '../src/composition/runtime.mts';
import { PUBLICATION_BINDING } from '../src/artifacts/publication.mts';
import {
  RESEARCH_DELIVERY_BINDING,
  deliveryCanonical
} from '../src/research-project/delivery-parts.mts';
import { sha256 } from '../src/artifacts/source.mts';
import { POSTGRES_SCOPE_LOCK } from '../src/postgres/owner-scope.mts';
import { randomBytes } from 'node:crypto';
import {
  createResearchProject,
  inspectResearchTask,
  readResearchDelivery,
  readResearchOutput,
  submitResearchTask,
  workResearchTask
} from '../src/research-project/project.mts';
import { importProjectSources } from '../src/research-project/sources.mts';
import { inspectResearchRecovery } from '../src/research-project/recovery.mts';
import {
  orderedFetch,
  orderedEndpoint,
  orderedSource,
  orderedBody,
  orderedFinal,
  orderedKeyName,
  orderedKey
} from './fixtures/ordered-delivery-transport.mjs';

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
      run: await store.inspectAsync(runId),
      publication: await store.publicationAsync(runId),
      tickets: (await admission.snapshot()).requests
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
    assert.deepEqual((await admission.snapshot()).requests, before.tickets);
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
        run: await store.inspectAsync(runId),
        publication: await store.publicationAsync(runId),
        tickets: (await admission.snapshot()).requests
      }),
      deliveryCanonical(before)
    );
    assert.deepEqual((await store.readResearchDeliveryContextAsync(runId)).parts, []);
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
      assert.equal(
        deliveryCanonical(await store.inspectAsync(runId)),
        deliveryCanonical(before.run)
      );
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
      assert.equal(
        deliveryCanonical(await store.inspectAsync(runId)),
        deliveryCanonical(before.run)
      );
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
      await assert.rejects(foreign.readResearchDeliveryContextAsync(before.run.runId), {
        code: 'UNKNOWN_RUN'
      });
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

async function nativeOrderProject(t) {
  await ensureMigration();
  const original = await temporary(t);
  const projectDir = join(original, 'project');
  const env = {
    OPEN_ETF_AGENT_RUNTIME_STORE: 'postgres',
    OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: process.env.V124_TEST_DATABASE_URL,
    [orderedKeyName]: orderedKey
  };
  const old = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  await createResearchProject({
    directory: projectDir,
    config: {
      schemaVersion: 'research-project@1',
      gateway: {
        mode: 'live',
        provider: 'mock-ordered',
        endpoint: orderedEndpoint,
        apiKeyEnv: orderedKeyName,
        model: 'local-fixture',
        protocol: 'chat-completions'
      },
      capabilities: ['report'],
      researchDelivery: 'ordered-research-delivery@1'
    }
  });
  const file = join(original, 'evidence.md');
  await writeFile(file, orderedSource);
  const { manifestSha256 } = await importProjectSources({ projectDir, files: [file] });
  const task = (runId) => ({ projectDir, runId });
  const submit = (runId) =>
    submitResearchTask({
      ...task(runId),
      sourceManifestSha256: manifestSha256,
      question: 'Read the exact original synthetic evidence and publish two ordered parts.',
      authorization: { providerApproved: true, dataApproved: true, costApproved: true }
    });
  return {
    projectDir,
    task,
    submit,
    async cold(command, runId, continues = false) {
      const transport = new URL('./fixtures/ordered-delivery-transport.mjs', import.meta.url).href;
      const guard =
        'data:text/javascript,' +
        encodeURIComponent(
          'Atomics.wait=()=>process.exit(91);' +
            (continues
              ? `import {orderedFetch} from ${JSON.stringify(transport)}; globalThis.fetch=orderedFetch({
                next(stage) { if (stage === "read" || stage === "part-one") process.exit(92); }
              });`
              : 'globalThis.fetch=()=>process.exit(92);')
        );
      const result = await execute(
        process.execPath,
        ['--import', guard, cli, command, '--project', projectDir, '--run', runId],
        { env, encoding: 'utf8', timeout: 15000 }
      );
      return JSON.parse(result.stdout);
    }
  };
}

test(
  'plain live ordered delivery appends under the native Session fence and cold CLI resumes only the committed prefix',
  { skip: !enabled, timeout: 45000 },
  async (t) => {
    const f = await nativeOrderProject(t);
    await f.submit('other');
    const independent = await inspectResearchTask(f.task('other'));
    await f.submit('ordered');
    const task = f.task('ordered');
    const controller = new AbortController();
    const stages = [],
      notified = [];
    const bridge = t.mock.method(Atomics, 'wait', () =>
      assert.fail('ordered research used the synchronous bridge')
    );
    const lock = new pg.Client({ connectionString: process.env.V124_TEST_DATABASE_URL });
    const key = '-' + randomBytes(6).readUIntBE(0, 6);
    await lock.connect();
    let inserted = 0;
    try {
      const [{ pid }] = (await lock.query('SELECT pg_backend_pid() AS pid')).rows;
      await lock.query('BEGIN');
      await lock.query(POSTGRES_SCOPE_LOCK, [key]);
      const originalQuery = pg.Client.prototype.query;
      t.mock.method(pg.Client.prototype, 'query', function (sql, ...args) {
        if (typeof sql === 'string' && sql.startsWith('INSERT INTO research_delivery_parts(')) {
          inserted++;
          return originalQuery
            .call(this, POSTGRES_SCOPE_LOCK, [key])
            .then(() => originalQuery.call(this, sql, ...args));
        }
        return originalQuery.call(this, sql, ...args);
      });
      const done = workResearchTask({
        ...task,
        apiKey: orderedKey,
        hostSignal: controller.signal,
        fetchImpl: orderedFetch({ next: (stage) => stages.push(stage) }),
        onDelivery({ receipt }) {
          notified.push(receipt);
          controller.abort();
        }
      }).then(
        (value) => ({ value }),
        (error) => ({ error })
      );
      const waiting = async () =>
        (
          await lock.query(
            'SELECT EXISTS(SELECT FROM pg_locks WHERE NOT granted AND $1=ANY(pg_blocking_pids(pid))) AS waiting',
            [pid]
          )
        ).rows[0].waiting;
      const started = performance.now();
      while (!(await waiting())) {
        assert.ok(performance.now() - started < 3500, 'ordered INSERT did not reach the real lock');
        const early = await Promise.race([done, delay(20)]);
        if (early?.error) throw early.error;
        assert.equal(early, undefined);
      }
      assert.deepEqual(await inspectResearchTask(f.task('other')), independent);
      assert.deepEqual((await readResearchDelivery(task)).parts, []);
      assert.deepEqual(notified, []);
      assert.ok(await waiting(), 'other PostgreSQL requests returned before section lock release');
      await lock.query('ROLLBACK');
      const { value, error } = await done;
      if (error) throw error;
      assert.equal(value.workerStatus, 'interrupted');
    } finally {
      await lock.end();
    }
    assert.deepEqual(stages, ['read', 'part-one']);
    assert.equal(inserted, 1);
    assert.equal(notified.length, 1);
    const original = await inspectResearchRecovery(task);
    assert.equal(original.recovery.checkpoint, 'tool-dispatched');
    assert.equal(original.recovery.reason, 'committed-local-delivery');
    assert.deepEqual(original.recovery.usage, { model: 2, tool: 2 });
    const [part] = original.delivery.parts;
    assert.equal(part.content.text, orderedBody);
    assert.equal(part.content.citations[0].source.sha256, sha256(orderedSource));
    const exactBytes = deliveryCanonical(part);
    const resume = await f.cold('resume', 'ordered', true);
    assert.equal(resume.resumed, true);
    assert.equal(resume.recovery.status, 'completed');
    assert.equal(deliveryCanonical(resume.delivery.parts[0]), exactBytes);
    assert.equal(resume.delivery.parts[1].receipt.previousHash, part.receipt.chainHash);
    assert.deepEqual(
      resume.delivery.parts.map((p) => p.receipt.ordinal),
      [1, 2]
    );
    assert.deepEqual(resume.recovery.usage, { model: 5, tool: 4 });
    assert.deepEqual(resume.capacity.requests.slice(0, 2), original.capacity.requests);
    assert.equal(resume.delivery.final.content.text, orderedFinal);
    const output = await readResearchOutput(task);
    assert.equal(output.report.sha256, sha256(output.report.text));
    const cold = await f.cold('resume', 'ordered');
    assert.equal(cold.resumed, false);
    assert.deepEqual(cold.delivery, resume.delivery);
    assert.deepEqual(cold.capacity, resume.capacity);
    assert.equal(bridge.mock.callCount(), 0);
    await noLocalDatabase(f.projectDir);
  }
);

for (const failure of ['unknown-model', 'part-commit-ack-missing', 'part-rollback-ack-missing']) {
  test(
    `native ordered delivery preserves original outcome without a resend: ${failure}`,
    { skip: !enabled, timeout: 35000 },
    async (t) => {
      const f = await nativeOrderProject(t);
      const task = f.task('target');
      await f.submit('target');
      const bridge = t.mock.method(Atomics, 'wait', () =>
        assert.fail('ordered research used the synchronous bridge')
      );
      const controller = new AbortController(),
        stages = [],
        notifications = [];
      const unknownModel = failure === 'unknown-model',
        committed = failure !== 'part-rollback-ack-missing';
      let insertions = 0,
        lostCommits = 0;
      const appending = new WeakSet(),
        query = pg.Client.prototype.query;
      t.mock.method(pg.Client.prototype, 'query', function (sql, ...args) {
        if (typeof sql === 'string' && sql.startsWith('INSERT INTO research_delivery_parts(')) {
          insertions++;
          if (!unknownModel) appending.add(this);
        }
        if (sql === 'COMMIT' && appending.delete(this)) {
          lostCommits++;
          return query.call(this, committed ? 'COMMIT' : 'ROLLBACK', ...args).then(() => {
            throw new Error('synthetic missing part COMMIT acknowledgement');
          });
        }
        return query.call(this, sql, ...args);
      });
      await workResearchTask({
        ...task,
        apiKey: orderedKey,
        hostSignal: controller.signal,
        fetchImpl: orderedFetch({
          next(stage) {
            stages.push(stage);
            if (unknownModel && stage === 'part-two') {
              controller.abort();
              throw new Error('synthetic unavailable provider outcome');
            }
          }
        }),
        onDelivery({ receipt }) {
          notifications.push(receipt);
        }
      });
      const original = await inspectResearchRecovery(task);
      assert.equal(original.delivery.parts.length, committed ? 1 : 0);
      assert.equal(original.delivery.final, null);
      assert.equal(original.recovery.canResume, false);
      assert.equal(
        original.recovery.reason,
        unknownModel ? 'model-outcome-unknown' : 'already-terminal'
      );
      assert.equal(insertions, 1);
      assert.equal(lostCommits, unknownModel ? 0 : 1);
      assert.equal(notifications.length, unknownModel ? 1 : 0);
      assert.deepEqual(
        stages,
        unknownModel ? ['read', 'part-one', 'part-two'] : ['read', 'part-one']
      );
      assert.deepEqual(original.recovery.usage, { model: unknownModel ? 3 : 2, tool: 2 });
      assert.deepEqual(
        original.capacity.requests.map(({ state, localRelease }) => [state, Boolean(localRelease)]),
        unknownModel
          ? [
              ['completed', false],
              ['completed', false],
              ['unknown', false]
            ]
          : [
              ['completed', false],
              ['completed', false]
            ]
      );
      const cold = await f.cold('resume', 'target');
      assert.equal(cold.resumed, false);
      assert.deepEqual(cold.recovery, original.recovery);
      assert.deepEqual(cold.delivery, original.delivery);
      assert.deepEqual(cold.capacity, original.capacity);
      assert.equal(bridge.mock.callCount(), 0);
    }
  );
}

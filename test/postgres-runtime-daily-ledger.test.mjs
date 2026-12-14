import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, lstat, rename, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';
import {
  createResearchProject,
  dailyWatchConfigVersion,
  inspectResearchProject
} from '../src/research-project.mjs';
import { prepareGuiLiveConfig } from '../src/gui-live-config.mjs';
import { startLocalGui, startLocalScheduledWorker } from '../src/gui-server.mjs';
import { openGuiDailyWatch } from '../src/gui-daily-watch.mjs';
import { dailyScope, openPostgresDailyWatch } from '../src/gui-host/daily-postgres.mts';
import { migrateDaily } from '../src/gui-host/migrate-daily.mts';
import { acquirePostgresScheduledWorker } from '../src/postgres/scheduled-worker.mts';
import { POSTGRES_SCOPE_LOCK, postgresScopeLockKey } from '../src/postgres/owner-scope.mts';

const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const limits = { skip: !connectionString && 'requires disposable PostgreSQL', timeout: 45000 };
const env = { ETF_GUI_PROVIDER_KEY: 'fixture-placeholder', ETF_GUI_DAILY_AUTORUN: '0' };
const liveConfig = {
  gateway: {
    provider: 'opencode-go-owner',
    endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
    model: 'offline-test',
    apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
  },
  limits: { model: 1 }
};
const start = Date.parse('2027-02-04T08:50:00+08:00');
const at = start + 600000;
const question = { question: 'Synthetic daily report', localTime: '09:00', enabled: true };
const exec = promisify(execFile);
const read = async (web) => {
  const response = await fetch(web.origin + '/api/daily-watch');
  assert.equal(response.status, 200);
  return response.json();
};
async function fixture(t, existing = true) {
  await mkdir('test-output', { recursive: true });
  const projectDir = await mkdtemp(resolve('test-output/pg-gui-daily-'));
  const settings = {
    OPEN_ETF_AGENT_RUNTIME_STORE: 'postgres',
    OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: connectionString
  };
  const old = new Map(Object.keys(settings).map((key) => [key, process.env[key]]));
  Object.assign(process.env, settings);
  const servers = [];
  t.after(async () => {
    for (const svc of servers) await svc.close();
    for (const [key, previous] of old)
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    await rm(projectDir, { recursive: true, force: true });
  });
  const counters = { models: 0, mail: 0 };
  const opts = {
    projectDir,
    env,
    liveConfig,
    dailyClock: () => at,
    async fetchImpl() {
      counters.models++;
      throw Error('Unexpected model call');
    },
    async onDailyCompleted() {
      counters.mail++;
      throw Error('Unexpected mail');
    }
  };
  const web = async () => {
    const svc = await startLocalGui({ ...opts, processRole: 'web' });
    servers.push(svc);
    return svc;
  };
  const worker = async () => {
    const svc = await startLocalScheduledWorker({
      ...opts,
      env: { ...env, ETF_GUI_DAILY_AUTORUN: '1' }
    });
    servers.push(svc);
    return svc;
  };
  const sidecar = join(projectDir, 'gui-daily-watch');
  if (existing)
    await createResearchProject({
      directory: projectDir,
      config: prepareGuiLiveConfig(liveConfig, env).config
    });
  return { projectDir, web, worker, sidecar, counters };
}

test(
  'PG web opens no SQLite ledger with autorun off; persisted tasks survive a Web restart',
  limits,
  async (t) => {
    const { web, sidecar } = await fixture(t, false);
    const first = await web();
    const response = await fetch(first.origin + '/api/daily-watch', {
      method: 'POST',
      headers: { origin: first.origin, 'content-type': 'application/json' },
      body: JSON.stringify(question)
    });
    assert.equal(response.status, 201);
    const saved = await response.json();
    await first.close();
    const cold = await web();
    const page = await read(cold);
    assert.equal(page.autorun, false);
    assert.deepEqual(
      page.items.map((x) => x.id),
      [saved.id]
    );
    await assert.rejects(lstat(sidecar), { code: 'ENOENT' });
  }
);

test(
  'PG Daily Watch and Digest open, claim and cold-read without the SQLite module',
  limits,
  async (t) => {
    const { projectDir, web, counters, sidecar } = await fixture(t);
    const { projectId } = await inspectResearchProject({ projectDir });
    const cli = async (mode) =>
      JSON.parse(
        (
          await exec(
            process.execPath,
            [
              '--no-experimental-sqlite',
              'test/fixtures/daily-postgres-no-sqlite.mjs',
              mode,
              projectDir,
              projectId
            ],
            { timeout: 15_000 }
          )
        ).stdout
      );
    const { pid, ...before } = await cli('seed');
    const { pid: coldPid, ...cold } = await cli('cold');
    assert.notEqual(coldPid, pid);
    assert.deepEqual(cold, before);
    const page = await read(await web());
    assert.deepEqual(
      page.items.map((item) => item.history),
      cold.history.map((item) => item.history)
    );
    assert.deepEqual(page.digest.history, cold.digest.history);
    assert.deepEqual(counters, { models: 0, mail: 0 });
    await assert.rejects(lstat(sidecar), { code: 'ENOENT' });
  }
);

test(
  'PG import verifies four legacy tables, preserves identity and holds ambiguous sends across restart',
  limits,
  async (t) => {
    const { projectDir, web, worker, sidecar, counters } = await fixture(t);
    const project = await inspectResearchProject({ projectDir });
    const configVersion = dailyWatchConfigVersion(project);
    const db = { connectionString, workspace: project.projectId };
    let now = start;
    const old = await openGuiDailyWatch(projectDir, { now: () => now });
    const emailVersion = 'injected-owner-mail@1',
      digestVersion = 'synthetic-digest';
    const saved = old.save({ ...question, emailEnabled: true }, undefined, {
      configVersion,
      emailVersion,
      fullWatchEmail: true
    });
    const second = old.save(
      { ...question, question: 'Digest fixture', digestEnabled: true },
      undefined,
      { configVersion, digestVersion }
    );
    old.digest.save({ enabled: true, localTime: '09:00' }, digestVersion);
    now = at;
    const claimed = old.claim(configVersion);
    old.freezeBaseline(claimed, null);
    old.settlement(claimed, 'completed', 'synthetic-original');
    const interrupted = old.claim(configVersion);
    assert.equal(interrupted.watchId, second.id);
    const frozen = old.digest.claim(digestVersion, configVersion, true);
    assert.equal(frozen.rows.length, 1);
    const expected = old.list({ emailVersion, configVersion, digestVersion });
    old.close();
    const bytes = await readFile(join(sidecar, 'watch.sqlite'));
    await assert.rejects(web(), /GUI_DAILY_MIGRATION_REQUIRED/);
    await assert.rejects(worker(), /GUI_DAILY_MIGRATION_REQUIRED/);
    await assert.rejects(
      migrateDaily(projectDir, 'initialize-empty'),
      /GUI_DAILY_MIGRATION_REQUIRED/
    );
    const lease = await acquirePostgresScheduledWorker(db);
    try {
      await assert.rejects(migrateDaily(projectDir, 'import'), /SCHEDULED_WORKER_ALREADY_RUNNING/);
    } finally {
      await lease.close();
    }
    const result = {
      verified: true,
      counts: { watch: 2, occurrence: 2, digest_config: 1, digest_day: 1 }
    };
    assert.deepEqual(await migrateDaily(projectDir, 'import'), result);
    assert.deepEqual(await migrateDaily(projectDir, 'import'), result);
    const cli = await exec(process.execPath, [
      'src/gui-host/migrate-daily.mts',
      'verify',
      projectDir
    ]);
    assert.deepEqual(JSON.parse(cli.stdout), result);
    assert.deepEqual(await readFile(join(sidecar, 'watch.sqlite')), bytes);
    await assert.rejects(web(), /GUI_DAILY_MIGRATION_REQUIRED/);
    await rename(sidecar, sidecar + '.preserved');
    const ledger = await openPostgresDailyWatch(projectDir, db, false, () => now);
    assert.deepEqual(await ledger.list({ emailVersion, configVersion, digestVersion }), expected);
    assert.equal(await ledger.claim(configVersion), null);
    assert.equal(await ledger.digest.claim(digestVersion, configVersion, true), null);
    assert.equal(await ledger.digest.confirmed(claimed.date, digestVersion), false);
    assert.equal(await ledger.emailConfirmed(saved.id, claimed.date, emailVersion), false);
    const first = await worker();
    await first.sweepDaily();
    await first.close();
    const cold = await worker();
    await cold.sweepDaily();
    await cold.close();
    const page = await read(await web());
    assert.deepEqual(
      page.items.map((x) => x.id),
      [saved.id, second.id]
    );
    assert.equal(page.items[0].history[0].emailStatus, 'unknown');
    assert.equal(page.items[1].history[0].status, 'unknown');
    assert.equal(page.digest.history[0].status, 'unknown');
    assert.deepEqual(counters, { models: 0, mail: 0 });
    await assert.rejects(lstat(sidecar), { code: 'ENOENT' });
  }
);

test(
  'PG refuses a missing binding, rejects malformed import atomically and never opens an empty replacement',
  limits,
  async (t) => {
    const { projectDir, web, sidecar } = await fixture(t);
    await assert.rejects(web(), /GUI_DAILY_BINDING_REQUIRED/);
    const old = await openGuiDailyWatch(projectDir, { now: () => start });
    old.save(question);
    old.close();
    const file = join(sidecar, 'watch.sqlite');
    const bad = new DatabaseSync(file);
    bad.exec('UPDATE watch SET enabled=99');
    bad.close();
    await assert.rejects(migrateDaily(projectDir, 'import'), /POSTGRES_SQL_23514/);
    const archive = sidecar + '.held';
    await rename(sidecar, archive);
    await assert.rejects(web(), /GUI_DAILY_BINDING_REQUIRED/);
    await assert.rejects(lstat(sidecar), { code: 'ENOENT' });
    await rename(archive, sidecar);
    const fixed = new DatabaseSync(file);
    fixed.exec('UPDATE watch SET enabled=1');
    fixed.close();
    assert.equal((await migrateDaily(projectDir, 'import')).counts.watch, 1);
    const changed = new DatabaseSync(file);
    changed.exec("UPDATE watch SET question='changed'");
    changed.close();
    await assert.rejects(migrateDaily(projectDir, 'import'), /GUI_DAILY_IMPORT_CONFLICT/);
  }
);

test(
  'PG concurrent Web/Worker writers and lost claim acknowledgement do not duplicate or expose cross-project rows',
  limits,
  async (t) => {
    const { projectDir } = await fixture(t);
    const db = {
      workspace: (await inspectResearchProject({ projectDir })).projectId,
      connectionString
    };
    await migrateDaily(projectDir, 'initialize-empty');
    let now = start;
    const open = () => openPostgresDailyWatch(projectDir, db, false, () => now);
    const a = await open(),
      b = await open();
    const requestId = 'w123456789012345678901234';
    const input = { ...question, requestId, emailEnabled: true };
    const options = { emailVersion: 'confirmed', fullWatchEmail: true };
    const [one, two] = await Promise.all([
      a.save(input, undefined, options),
      b.save(input, undefined, options)
    ]);
    assert.deepEqual(one, two);
    await assert.rejects(
      b.save({ ...input, question: 'mismatch' }, undefined, options),
      /GUI_DAILY_ID_CONFLICT/
    );
    const blocker = new pg.Client({ connectionString });
    await blocker.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query(POSTGRES_SCOPE_LOCK, [postgresScopeLockKey(dailyScope(db.workspace))]);
      const edit = b.save({ ...question, question: 'Edited' }, one.id);
      assert.equal((await a.list())[0].question, question.question);
      await blocker.query('ROLLBACK');
      await edit;
    } finally {
      await blocker.end();
    }
    const digest = 'destination';
    const item = await b.save(
      { ...question, question: 'Later', localTime: '09:15', digestEnabled: true },
      undefined,
      { digestVersion: digest }
    );
    await a.digest.save({ localTime: '09:00', enabled: true }, digest);
    now = at;
    const [slot, other] = await Promise.all([
      a.digest.claim(digest, null, true),
      b.digest.claim(digest, null, true)
    ]);
    assert.equal([slot, other].filter(Boolean).length, 1);
    const { date } = slot ?? other;
    assert.equal(await a.digest.confirmed(date, digest), true);
    await b.save({ ...question, localTime: '09:15', digestEnabled: false }, item.id);
    assert.equal(await a.digest.confirmed(date, digest), false);
    const original = pg.Client.prototype.query;
    let injected = 0;
    try {
      pg.Client.prototype.query = async function (sql, ...args) {
        const result = await original.call(this, sql, ...args);
        if (sql === 'COMMIT' && injected++ === 0) throw Error('Synthetic lost ACK');
        return result;
      };
      await assert.rejects(a.claim(), /POSTGRES_ACK_UNKNOWN/);
    } finally {
      pg.Client.prototype.query = original;
    }
    assert.equal(injected, 1);
    const cold = await open();
    assert.equal((await cold.pending()).length, 1);
    assert.equal(await cold.claim(), null);
    const [claim] = await cold.pending();
    await a.freezeBaseline(claim, null);
    await assert.rejects(
      b.freezeBaseline(claim, { unexpected: true }),
      /GUI_DAILY_BASELINE_CHANGED/
    );
    await b.settlement(claim, 'completed', 'run-1');
    assert.equal(
      await a.emailConfirmed(one.id, claim.date, 'confirmed', { fullWatchEmail: true }),
      true
    );
    await a.save({ ...question, emailEnabled: false }, one.id);
    assert.equal(
      await b.emailConfirmed(one.id, claim.date, 'confirmed', { fullWatchEmail: true }),
      false
    );
    const isolated = await openPostgresDailyWatch(
      projectDir,
      { ...db, workspace: randomUUID() },
      true
    );
    assert.deepEqual(await isolated.list(), []);
    now += 86400000;
    const pair = await Promise.all([a.claim(), b.claim()]);
    assert.equal(pair.filter(Boolean).length, 1);
  }
);

test(
  'PG digest delivery rechecks consent asynchronously and never authorizes a legacy sync callback',
  limits,
  async (t) => {
    const { projectDir } = await fixture(t, false);
    let now = start,
      attempts = 0,
      sends = 0;
    let web;
    const ownerDailyDigest = {
      version: 'digest-fixture',
      recipientPreview: 'owner@example.invalid',
      async deliver(job) {
        attempts++;
        assert.equal(job.confirmed(), false);
        assert.equal(await job.confirmCurrent(), true);
        const response = await post('/api/daily-digest', { enabled: false, localTime: '09:00' });
        assert.equal(response.status, 200);
        if (await job.confirmCurrent()) sends++;
        return { status: 'not-dispatched' };
      }
    };
    const options = {
      projectDir,
      env,
      liveConfig,
      ownerDailyDigest,
      dailyClock: () => now,
      fetchImpl() {
        assert.fail('No model call allowed');
      }
    };
    web = await startLocalGui({ ...options, processRole: 'web' });
    const post = (path, body) =>
      fetch(web.origin + path, {
        method: 'POST',
        headers: { origin: web.origin, 'content-type': 'application/json' },
        body: JSON.stringify(body)
      });
    let worker;
    try {
      const consentToken = (await read(web)).digest.consentToken;
      assert.equal(
        (
          await post('/api/daily-watch', {
            ...question,
            digestEnabled: true,
            digestConsentToken: consentToken
          })
        ).status,
        201
      );
      assert.equal(
        (await post('/api/daily-digest', { enabled: true, localTime: '09:00', consentToken }))
          .status,
        200
      );
      worker = await startLocalScheduledWorker(options);
      now = at;
      await worker.sweepDigest();
      await worker.sweepDigest();
      assert.deepEqual([attempts, sends], [1, 0]);
      const page = await read(web);
      assert.equal(page.digest.enabled, false);
      assert.equal(page.digest.history[0].status, 'not-dispatched');
    } finally {
      await worker?.close();
      await web.close();
    }
  }
);

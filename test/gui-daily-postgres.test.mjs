import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import test from 'node:test';
import { openGuiDailyWatch } from '../src/gui-daily-watch.mjs';
import { newProjectPersistence, projectPostgres } from '../src/project-persistence.mjs';
import { requireLocalDatabase } from '../src/local-database.mjs';

const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const hosted = { skip: !connectionString && 'needs isolated PostgreSQL with the daily tables' };
const start = Date.parse('2026-11-22T07:00:00+08:00');
const input = {
  question: 'Example',
  localTime: '08:00',
  enabled: true,
  digestEnabled: true,
  requestId: 'w' + 'a'.repeat(24)
};
const digest = { localTime: '09:00', enabled: true };
const binding = { digestVersion: 'recipient-v1' };
async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'hosted-watch-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('production cannot create or open a local database, even without the store variable', async (t) => {
  const prod = { NODE_ENV: 'production' };
  assert.throws(() => newProjectPersistence(prod), { code: 'PROJECT_POSTGRES_URL_REQUIRED' });
  assert.throws(() => projectPostgres({}, prod), {
    code: 'PROJECT_POSTGRES_FRESH_WORKSPACE_REQUIRED'
  });
  assert.equal(
    newProjectPersistence({
      ...prod,
      OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: 'postgresql:///example'
    }),
    'postgres@1'
  );
  for (const env of [
    prod,
    { OPEN_ETF_AGENT_RUNTIME_STORE: 'postgres' },
    { OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: '' }
  ]) {
    assert.throws(() => requireLocalDatabase(env), { code: 'PROJECT_LOCAL_DATABASE_DISABLED' });
  }
  const dir = await temp(t);
  await assert.rejects(
    promisify(execFile)(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
    import { openGuiDailyWatch } from './src/gui-daily-watch.mjs';
    await openGuiDailyWatch(process.argv[1]);
  `,
        dir
      ],
      { env: prod }
    ),
    (e) => e.stderr.includes('PROJECT_LOCAL_DATABASE_DISABLED')
  );
  assert.deepEqual(await readdir(dir), []);
});

test('a PostgreSQL project never falls back on connection failure', async (t) => {
  const dir = await temp(t);
  await assert.rejects(
    openGuiDailyWatch(dir, {
      postgres: {
        workspace: randomUUID(),
        connectionString: 'postgresql://127.0.0.1:1/unavailable'
      }
    }),
    { code: 'POSTGRES_UNAVAILABLE' }
  );
  assert.deepEqual(await readdir(dir), []);
});

test(
  'daily watch and digest use one database across separate directory trees and competing workers',
  hosted,
  async (t) => {
    const left = await temp(t),
      right = await temp(t);
    const postgres = { workspace: randomUUID(), connectionString };
    let time = start;
    const now = () => time;
    const web = await openGuiDailyWatch(left, { now, postgres }),
      worker = await openGuiDailyWatch(right, { now, postgres });
    const other = await openGuiDailyWatch(left, {
      now,
      postgres: { ...postgres, workspace: randomUUID() }
    });
    const { id } = await web.save(input, undefined, binding);
    await web.digest.save(digest, binding.digestVersion);
    assert.equal((await worker.list(binding))[0].id, id);
    assert.deepEqual(await other.list(), []);
    assert.equal((await other.digest.describe(binding.digestVersion)).enabled, false);
    time += 7200000;
    const claims = (await Promise.all([web.claim(), worker.claim()])).filter(Boolean);
    assert.equal(claims.length, 1);
    const [slot] = claims;
    await worker.freezeBaseline(slot, { answer: 'old' });
    await assert.rejects(web.freezeBaseline(slot, { answer: 'other' }), {
      code: 'GUI_DAILY_BASELINE_CHANGED'
    });
    await worker.settlement(slot, 'completed', 'run-1');
    const take = (db) => db.digest.claim(binding.digestVersion, null, true);
    const days = (await Promise.all([take(worker), take(web)])).filter(Boolean);
    assert.equal(days.length, 1);
    assert.equal(days[0].rows[0].runId, 'run-1');
    assert.equal(await worker.digest.confirmed(slot.date, binding.digestVersion), true);
    const { requestId, ...edit } = input;
    await web.save({ ...edit, digestEnabled: false }, id, binding);
    assert.equal(await worker.digest.confirmed(slot.date, binding.digestVersion), false);
    await worker.digest.settle(slot.date, 'not-dispatched');
    const cold = await openGuiDailyWatch(right, { now, postgres });
    assert.equal(await cold.claim(), null);
    assert.equal(await take(cold), null);
    assert.equal((await cold.list())[0].history[0].baseline.answer, 'old');
    assert.deepEqual(await cold.baselineCandidates({ ...slot, date: '2026-11-23' }), [
      {
        date: slot.date,
        conversationId: slot.conversationId,
        messageId: slot.messageId,
        runId: 'run-1'
      }
    ]);
    for (const dir of [left, right]) assert.deepEqual(await readdir(dir), []);
  }
);

test(
  'offline import retains completed sends, blocks stale copies, verifies repeats and refuses divergent data',
  hosted,
  async (t) => {
    const projectDir = await temp(t);
    const env = {
      ...process.env,
      NODE_ENV: 'production',
      OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: connectionString
    };
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
    import {createResearchProject} from './src/research-project.mjs';
    const record=await createResearchProject({directory:process.argv[1],config:{
      schemaVersion:'research-project@1',gateway:{mode:'fixture',provider:'test',protocol:'fixture@1',model:'composition'},capabilities:['report']}});
    console.log(record.projectId)
  `,
        projectDir
      ],
      { env }
    );
    const postgres = { workspace: stdout.trim(), connectionString };
    let time = start;
    const now = () => time;
    const old = await openGuiDailyWatch(projectDir, { now });
    old.save(input, undefined, binding);
    old.digest.save(digest, binding.digestVersion);
    time += 7200000;
    const slot = old.claim();
    old.settlement(slot, 'completed', 'first-run');
    old.digest.claim(binding.digestVersion, null, true);
    old.digest.settle(slot.date, 'accepted');
    const before = old.list(binding),
      history = old.digest.describe(binding.digestVersion);
    old.close();
    const open = () => openGuiDailyWatch(projectDir, { now, postgres });
    const migrate = async () =>
      JSON.parse(
        (
          await promisify(execFile)(
            process.execPath,
            ['scripts/deploy/import-daily-watch.mjs', '--project', projectDir],
            { env }
          )
        ).stdout
      );
    await assert.rejects(open(), { code: 'GUI_DAILY_MIGRATION_REQUIRED' });
    for (let i = 0; i < 2; i++)
      assert.deepEqual((await migrate()).counts, {
        watch: 1,
        occurrence: 1,
        digest_config: 1,
        digest_day: 1
      });
    await assert.rejects(open(), { code: 'GUI_DAILY_MIGRATION_REQUIRED' });
    const dir = join(projectDir, 'gui-daily-watch'),
      backup = join(projectDir, 'old-snapshot');
    await rename(dir, backup);
    const cold = await open();
    assert.deepEqual(await cold.list(binding), before);
    assert.deepEqual(await cold.digest.describe(binding.digestVersion), history);
    assert.equal(await cold.claim(), null);
    assert.equal(await cold.digest.claim(binding.digestVersion, null, true), null);
    await cold.digest.save({ ...digest, enabled: false }, binding.digestVersion);
    await rename(backup, dir);
    await assert.rejects(migrate(), (error) => error.stderr.includes('GUI_DAILY_TARGET_CONFLICT'));
    assert.equal((await cold.digest.describe(binding.digestVersion)).enabled, false);
  }
);

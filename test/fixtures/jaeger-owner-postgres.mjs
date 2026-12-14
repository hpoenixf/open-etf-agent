import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { prepareOwnerLangfuse } from '../../src/gui-host/langfuse.mts';
import { provisionFreshPostgresJaeger } from '../../src/gui-host/jaeger-receipt-owner.mts';
import { createResearchProject } from '../../src/research-project/project.mts';
import { prepareGuiLiveConfig } from '../../src/gui-host/live-config.mts';
import { startLocalGui } from '../../src/gui-host/server.mts';
import { withPostgresRuntimeScope } from '../../src/postgres/async-transaction.mts';
import { postgresOwnerScope } from '../../src/postgres/owner-scope.mts';

const db = process.env.OPEN_ETF_TEST_POSTGRES_URL;
assert.ok(db, 'requires a provisioned disposable PostgreSQL runtime');
process.env.OPEN_ETF_AGENT_RUNTIME_STORE = 'postgres';
process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL = db;
const exec = promisify(execFile);
const liveConfig = {
  gateway: {
    provider: 'opencode-go-owner',
    endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
    model: 'offline-test',
    apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
  },
  limits: { model: 1 }
};
const now = Date.parse('2027-02-01T00:00:00Z');
const fakeSalt = 'trace-' + 'a'.repeat(37);
const settings = { salt: fakeSalt, environment: 'stage' };
function receipt(runId) {
  return {
    runId,
    status: 'completed',
    admittedAt: now + 1000,
    delivery: 'report',
    modelUsed: 0,
    toolUsed: 0,
    modelLimit: 1,
    toolLimit: 1
  };
}
async function sample(t) {
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp(resolve('test-output/jaeger-owner-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  let count = 0,
    drop = false,
    provider = 0;
  const listener = createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/traces') {
      res.writeHead(400).end();
      return;
    }
    req.resume();
    req.on('end', () => {
      count++;
      if (drop) {
        req.socket.destroy();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    });
  });
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  t.after(() => new Promise((ok, fail) => listener.close((e) => (e ? fail(e) : ok()))));
  const env = {
    ETF_GUI_PROVIDER_KEY: 'fixture-model-never-called',
    ETF_LANGFUSE_ENABLED: '1',
    ETF_LANGFUSE_PROFILE: 'jaeger',
    ETF_LANGFUSE_TRACE_SALT: fakeSalt,
    ETF_JAEGER_ENVIRONMENT: settings.environment,
    ETF_JAEGER_RECEIPT_STORE: 'postgres',
    ETF_JAEGER_OTLP_PORT: String(listener.address().port)
  };
  const config = prepareGuiLiveConfig(liveConfig, env).config;
  return {
    root,
    env,
    config,
    count: () => count,
    provider: () => provider,
    drop(value) {
      drop = value;
    },
    async stamp(name) {
      return createResearchProject({ directory: join(root, name), config });
    },
    async web(name) {
      return startLocalGui({
        projectDir: join(root, name),
        processRole: 'web',
        env,
        liveConfig,
        async fetchImpl() {
          provider++;
          throw new Error('no model calls');
        }
      });
    }
  };
}
async function trace(env, dir, id) {
  const owner = prepareOwnerLangfuse(env, { now: () => now + 2000 });
  assert.ok(owner);
  owner.start().finish(dir, receipt(id));
  await owner.drain();
}

test(
  'missing Jaeger binding holds exports but a real PG Workspace can still start and read its application state',
  { timeout: 15000 },
  async (t) => {
    const fx = await sample(t);
    const dir = join(fx.root, 'fresh');
    const web = await fx.web('fresh');
    try {
      const response = await fetch(web.origin + '/api/daily-watch');
      assert.equal(response.status, 200);
      assert.deepEqual((await response.json()).items, []);
    } finally {
      await web.close();
    }
    await trace(fx.env, dir, 'no-binding');
    assert.equal(fx.count(), 0);
    await assert.rejects(lstat(join(dir, 'jaeger-export')), { code: 'ENOENT' });
    assert.equal(fx.provider(), 0);
  }
);

test('PG switch is explicit and closes on old files, active history or selection without a bound database row', async (t) => {
  const fx = await sample(t);
  for (const name of ['legacy', 'active', 'marker-only']) await fx.stamp(name);
  const legacy = join(fx.root, 'legacy');
  const legacyDir = join(legacy, 'jaeger-export');
  await mkdir(legacyDir);
  const fixture = join(legacyDir, 'receipts.sqlite');
  const untouched = 'disposable sentinel, not a SQLite database';
  await writeFile(fixture, untouched);
  await assert.rejects(
    provisionFreshPostgresJaeger(legacy, settings, () => now),
    { code: 'JAEGER_RECEIPT_LEGACY_HELD' }
  );
  await trace(fx.env, legacy, 'no-legacy-switch');
  assert.equal(await readFile(fixture, 'utf8'), untouched);
  assert.deepEqual(await readdir(legacyDir), ['receipts.sqlite']);
  const active = join(fx.root, 'active');
  await mkdir(join(active, 'conversations'));
  await assert.rejects(
    provisionFreshPostgresJaeger(active, settings, () => now),
    { code: 'JAEGER_RECEIPT_FRESH_PROJECT_REQUIRED' }
  );
  const unclaimed = join(fx.root, 'marker-only');
  const { projectId } = JSON.parse(await readFile(join(unclaimed, 'project.json'), 'utf8'));
  await writeFile(
    join(unclaimed, 'jaeger-postgres-selected.json'),
    JSON.stringify({ schemaVersion: 'jaeger-postgres-selected@1', projectId })
  );
  await trace(fx.env, unclaimed, 'no-database-row');
  await assert.rejects(lstat(join(unclaimed, 'jaeger-export')), { code: 'ENOENT' });
  assert.equal(fx.count(), 0);
});

test(
  'explicit fresh PG binding sends once; restarted host, wrong namespace and omitted flag cannot retry unknown',
  { timeout: 20000 },
  async (t) => {
    const fx = await sample(t);
    const { projectId } = await fx.stamp('selected');
    const dir = join(fx.root, 'selected');
    await provisionFreshPostgresJaeger(dir, settings, () => now);
    fx.drop(true);
    await trace(fx.env, dir, 'ambiguous-run');
    assert.equal(fx.count(), 1);
    const scope = postgresOwnerScope(
      { workspace: projectId, namespace: 'owner' },
      'jaeger-receipts'
    );
    assert.deepEqual(
      await withPostgresRuntimeScope(
        db,
        { scope, readOnly: true },
        async (tx) => (await tx.query('SELECT state FROM jaeger_receipt_slots')).rows
      ),
      [{ state: 'unknown' }]
    );
    await assert.rejects(
      withPostgresRuntimeScope(db, { scope }, (tx) =>
        tx.query("UPDATE jaeger_receipt_owner SET identity = repeat('b', 64)")
      ),
      { code: 'POSTGRES_SQL_42501' }
    );
    const moduleUrl = new URL('../../src/gui-host/langfuse.mts', import.meta.url);
    await exec(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
    import { prepareOwnerLangfuse } from ${JSON.stringify(moduleUrl.href)};
    const restored = prepareOwnerLangfuse(JSON.parse(process.env.FIXTURE_ENV), {now: () => ${now + 2000}});
    restored.start().finish(process.env.FIXTURE_PROJECT, ${JSON.stringify(receipt('ambiguous-run'))});
    await restored.drain();
  `
      ],
      {
        env: {
          OPEN_ETF_AGENT_RUNTIME_STORE: 'postgres',
          OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: db,
          FIXTURE_ENV: JSON.stringify(fx.env),
          FIXTURE_PROJECT: dir
        },
        timeout: 12000
      }
    );
    fx.drop(false);
    await trace(
      { ...fx.env, ETF_LANGFUSE_TRACE_SALT: 'trace-' + 'b'.repeat(37) },
      dir,
      'ambiguous-run'
    );
    await trace({ ...fx.env, ETF_JAEGER_ENVIRONMENT: 'production' }, dir, 'ambiguous-run');
    assert.equal(prepareOwnerLangfuse({ ...fx.env, ETF_JAEGER_RECEIPT_STORE: undefined }), null);
    assert.equal(fx.count(), 1);
    await trace(fx.env, dir, 'genuinely-new-run');
    await trace(fx.env, dir, 'genuinely-new-run');
    assert.equal(fx.count(), 2);
    await assert.rejects(lstat(join(dir, 'jaeger-export')), { code: 'ENOENT' });
    assert.equal(fx.provider(), 0);
  }
);

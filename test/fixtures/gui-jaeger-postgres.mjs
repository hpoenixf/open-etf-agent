import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import { lstat, mkdir, mkdtemp, readFile, rename, writeFile, rm } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { prepareOwnerLangfuse } from '../../src/gui-host/langfuse.mts';
import { prepareGuiLiveConfig } from '../../src/gui-host/live-config.mts';
import { receiptRetentionMs } from '../../src/gui-host/jaeger-receipt-contract.mts';
import { provisionFreshPostgresJaeger } from '../../src/gui-host/jaeger-receipt-owner.mts';
import { openPostgresDailyWatch } from '../../src/gui-host/daily-postgres.mts';
import {
  createResearchProject,
  inspectResearchProject
} from '../../src/research-project/project.mts';
import { withPostgresRuntimeScope } from '../../src/postgres/async-transaction.mts';
import { postgresOwnerScope } from '../../src/postgres/owner-scope.mts';
import { startLocalGui } from '../../src/gui-host/server.mts';

const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;
assert.ok(connectionString, 'requires a provisioned disposable PostgreSQL Jaeger fixture');
const dsn = new URL(connectionString);
assert.equal(dsn.protocol, 'postgresql:');
assert.equal(dsn.hostname, '127.0.0.1');
assert.equal(dsn.username, 'jaeger_runtime');
assert.equal(dsn.pathname, '/jaeger_fixture');
assert.equal(dsn.search, '');
process.env.OPEN_ETF_AGENT_RUNTIME_STORE = 'postgres';
process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL = connectionString;

const localEnv = {
  ETF_LANGFUSE_ENABLED: '1',
  ETF_LANGFUSE_PROFILE: 'jaeger',
  ETF_JAEGER_RECEIPT_STORE: 'postgres',
  ETF_JAEGER_OTLP_PORT: '4318',
  ETF_LANGFUSE_TRACE_SALT: 'trace-synthetic-identifier-salt-only-do-not-use',
  ETF_GUI_PROVIDER_KEY: 'private-gateway-key'
};
const liveConfig = {
  gateway: {
    provider: 'opencode-go-owner',
    endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
    model: 'private-model-alias',
    apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
  },
  limits: { model: 4 },
  connectivity: { web: true }
};
async function project(t, env, now) {
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp(resolve('test-output/gui-jaeger-pg-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, 'project');
  const { config } = prepareGuiLiveConfig(liveConfig, env);
  await createResearchProject({ directory: dir, config });
  await provisionFreshPostgresJaeger(
    dir,
    {
      salt: env.ETF_LANGFUSE_TRACE_SALT,
      environment: env.ETF_JAEGER_ENVIRONMENT
    },
    now
  );
  return dir;
}
async function collector(t, { status = 200, body = '{}', headers = {} } = {}) {
  const packets = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const part of req) chunks.push(part);
    packets.push({
      url: req.url,
      headers: req.headers,
      body: Buffer.concat(chunks).toString('utf8')
    });
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(body);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((ok) => server.close(ok)));
  return { packets, port: String(server.address().port) };
}
const meta = (span, k) =>
  span.attributes.find((a) => a.key === 'langfuse.observation.metadata.' + k)?.value.stringValue;
async function stored(dir) {
  await assert.rejects(lstat(join(dir, 'jaeger-export')), { code: 'ENOENT' });
  const { projectId } = await inspectResearchProject({ projectDir: dir });
  const scope = postgresOwnerScope({ workspace: projectId, namespace: 'owner' }, 'jaeger-receipts');
  return withPostgresRuntimeScope(
    connectionString,
    { scope, readOnly: true },
    async (tx) =>
      (
        await tx.query(
          'SELECT trace_id AS id, recorded, state FROM jaeger_receipt_slots WHERE trace_id IS NOT NULL ORDER BY trace_id'
        )
      ).rows
  );
}
async function receipt(dir) {
  for (let i = 0; i < 150; i++) {
    const rows = await stored(dir);
    if (rows[0]?.state !== 'unknown' && rows.length) return rows[0];
    await delay(20);
  }
  throw Error('missing settled export receipt');
}
test('owner GUI admits and publishes once; Jaeger gets only bounded metadata over native OTLP', async (t) => {
  const sink = await collector(t, { body: '{"partialSuccess":{}}' });
  const env = { ...localEnv, ETF_JAEGER_OTLP_PORT: sink.port };
  const dir = await project(t, env);
  // This test precreates its PG project for Jaeger. The Workspace opens an
  // existing project, so provision its independent native Daily binding first.
  const { projectId } = await inspectResearchProject({ projectDir: dir });
  const daily = await openPostgresDailyWatch(dir, { workspace: projectId, connectionString }, true);
  daily.close();
  let calls = 0;
  const gui = await startLocalGui({
    projectDir: dir,
    env,
    liveConfig,
    fetchImpl: async () => {
      calls++;
      return Response.json(
        calls === 1
          ? {
              choices: [
                {
                  message: {
                    role: 'assistant',
                    tool_calls: [
                      {
                        id: 'private-tool-id',
                        type: 'function',
                        function: {
                          name: 'public_web_continue',
                          arguments: '{"cursor":"private-cursor"}'
                        }
                      }
                    ]
                  },
                  finish_reason: 'tool_calls'
                }
              ]
            }
          : {
              choices: [
                {
                  message: { role: 'assistant', content: 'Private owner answer text' },
                  finish_reason: 'stop'
                }
              ],
              usage: { prompt_tokens: 11, completion_tokens: 8, total_tokens: 19 }
            }
      );
    },
    langfuseOptions: { send: async () => assert.fail('cloud fetch cannot receive a local send') }
  });
  t.after(() => gui.close());
  const post = (path, b) =>
    fetch(gui.origin + path, {
      method: 'POST',
      headers: { origin: gui.origin, 'content-type': 'application/json' },
      body: JSON.stringify(b)
    });
  const { id } = await post('/api/conversations', {}).then((r) => r.json());
  const path = '/api/conversations/' + id,
    input = { messageId: 'private-message-id', question: 'private prompt text' };
  assert.equal((await post(path + '/messages', input)).status, 202);
  assert.equal((await receipt(dir)).state, 'transport-accepted');
  const answer = await fetch(gui.origin + path + '/messages/' + input.messageId + '/body').then(
    (r) => r.json()
  );
  assert.equal(answer.body.text, 'Private owner answer text');
  assert.equal((await post(path + '/messages', input)).status, 202);
  assert.equal(calls, 2);
  assert.equal(sink.packets.length, 1);
  const packet = sink.packets[0];
  assert.equal(packet.url, '/v1/traces');
  assert.equal(packet.headers.authorization, undefined);
  assert.equal(packet.headers['x-langfuse-ingestion-version'], undefined);
  for (const secret of [
    id,
    'private-gateway-key',
    'private-model-alias',
    'private-tool-id',
    'private-cursor',
    'public_web_continue',
    'Private owner answer text',
    'private-message-id',
    'private prompt text',
    localEnv.ETF_LANGFUSE_TRACE_SALT
  ])
    assert.equal(packet.body.includes(secret), false);
  const spans = JSON.parse(packet.body).resourceSpans[0].scopeSpans[0].spans;
  assert.deepEqual(
    spans.map((s) => s.name),
    ['Research Run', 'Model dispatch', 'Model dispatch', 'Tool result', 'Delivery confirmed']
  );
  assert.ok(spans.every((s) => /^[a-f0-9]{32}$/.test(s.traceId) && s.traceId === spans[0].traceId));
  assert.equal(meta(spans[0], 'delivery_status'), 'published');
  assert.equal(meta(spans[4], 'readback'), 'publication');
  assert.ok(
    spans[2].attributes.some(
      (a) =>
        a.key === 'langfuse.observation.usage_details' &&
        a.value.stringValue === '{"input":11,"output":8,"total":19}'
    )
  );
});
test('follow-up destinations are never contacted and rejected/partial/ambiguous outcomes settle once', async (t) => {
  const redirect = await collector(t);
  for (const [config, want] of [
    [
      { status: 307, headers: { location: 'http://127.0.0.1:' + redirect.port + '/v1/traces' } },
      'rejected'
    ],
    [{ body: '{"partialSuccess":{"rejectedSpans":"1"}}' }, 'partial'],
    [{ body: '{"partialSuccess":"invalid"}' }, 'unknown'],
    [
      { body: '{"partialSuccess":{"rejectedSpans":"0","errorMessage":"warning"}}' },
      'transport-accepted'
    ],
    [{ body: '' }, 'unknown'],
    [{ body: 'x'.repeat(8193) }, 'unknown']
  ]) {
    const sink = await collector(t, config);
    const admittedAt = Date.now();
    const env = { ...localEnv, ETF_JAEGER_OTLP_PORT: sink.port };
    const dir = await project(t, env, () => admittedAt);
    for (let i = 0; i < 2; i++) {
      const exporter = prepareOwnerLangfuse(env, { now: () => admittedAt + i });
      if (i === 0) await exporter.sweep(dir);
      exporter.start().finish(dir, {
        runId: 'synthetic-test-run',
        status: 'failed',
        delivery: 'not-created',
        admittedAt
      });
      await exporter.drain();
    }
    assert.equal((await stored(dir))[0].state, want);
    assert.equal(sink.packets.length, 1);
  }
  assert.equal(redirect.packets.length, 0);
});

test('seven-day receipt aging keeps ambiguous exports until cutoff and blocks replay after purge, restart and clock rollback', async (t) => {
  const sink = await collector(t, { body: 'invalid JSON' });
  const started = Date.now();
  let time = started;
  const env = { ...localEnv, ETF_JAEGER_OTLP_PORT: sink.port };
  const dir = await project(t, env, () => started);
  const make = () => prepareOwnerLangfuse(env, { now: () => time });
  const emit = async (e, admittedAt, id = 'original-run') => {
    e.start().finish(dir, { runId: id, status: 'failed', delivery: 'not-created', admittedAt });
    await e.drain();
  };
  await make().sweep(dir);
  const admittedAt = ++time;
  await emit(make(), admittedAt);
  assert.equal(sink.packets.length, 1);
  assert.equal((await stored(dir))[0].state, 'unknown');
  // Product history and old cloud exporter evidence are not a cleanup scope.
  await mkdir(join(dir, 'history'));
  await writeFile(join(dir, 'history', 'report.json'), 'saved answer');
  await mkdir(join(dir, 'langfuse-export'));
  await writeFile(join(dir, 'langfuse-export', 'protected.json'), 'existing cloud evidence');
  time = admittedAt + receiptRetentionMs - 1;
  await make().sweep(dir);
  await emit(make(), admittedAt);
  assert.equal((await stored(dir)).length, 1);
  assert.equal(sink.packets.length, 1);
  time++;
  await make().sweep(dir);
  assert.deepEqual(await stored(dir), []);
  await emit(make(), admittedAt);
  time = admittedAt + 1000;
  await emit(make(), admittedAt);
  await emit(make(), time, 'clock-rollback-run');
  assert.equal(sink.packets.length, 1);
  assert.deepEqual(await stored(dir), []);
  time = admittedAt + receiptRetentionMs + 1;
  await emit(make(), time, 'fresh-run');
  assert.equal(sink.packets.length, 2);
  assert.equal((await stored(dir)).length, 1);
  assert.equal(await readFile(join(dir, 'history', 'report.json'), 'utf8'), 'saved answer');
  assert.equal(
    await readFile(join(dir, 'langfuse-export', 'protected.json'), 'utf8'),
    'existing cloud evidence'
  );
  await rename(join(dir, 'jaeger-postgres-selected.json'), join(dir, 'held-selection.json'));
  await emit(make(), time, 'lost-selection-run');
  assert.equal(sink.packets.length, 2);
  assert.equal((await stored(dir)).length, 1);
});

test('stage and production share one loopback collector without sharing service identity or trace IDs', async (t) => {
  const sink = await collector(t);
  const time = Date.now();
  const config = { ...localEnv, ETF_JAEGER_OTLP_PORT: sink.port };
  for (const slot of ['stage', 'production', undefined]) {
    const env = { ...config, ETF_JAEGER_ENVIRONMENT: slot };
    const dir = await project(t, env, () => time);
    const e = prepareOwnerLangfuse(env, { now: () => time });
    await e.sweep(dir);
    e.start().finish(dir, {
      runId: 'same-input-id',
      status: 'completed',
      delivery: 'publication',
      admittedAt: time
    });
    await e.drain();
    assert.equal((await stored(dir))[0].state, 'transport-accepted');
    const reloaded = prepareOwnerLangfuse(
      { ...config, ETF_JAEGER_ENVIRONMENT: slot },
      { now: () => time }
    );
    reloaded.start().finish(dir, {
      runId: 'same-input-id',
      status: 'completed',
      delivery: 'publication',
      admittedAt: time
    });
    await reloaded.drain();
  }
  const records = sink.packets.map((p) => JSON.parse(p.body).resourceSpans[0]);
  assert.deepEqual(
    records.map((p) => p.resource.attributes[0].value.stringValue),
    ['open-etf-agent-stage', 'open-etf-agent-production', 'open-etf-agent']
  );
  assert.equal(new Set(records.map((p) => p.scopeSpans[0].spans[0].traceId)).size, 3);
  for (const value of ['', 'staging', 'prod', 'private.example', null])
    assert.equal(prepareOwnerLangfuse({ ...config, ETF_JAEGER_ENVIRONMENT: value }), null);
  assert.equal(
    prepareOwnerLangfuse({
      ETF_LANGFUSE_ENABLED: '1',
      ETF_LANGFUSE_TRACE_SALT: config.ETF_LANGFUSE_TRACE_SALT,
      ETF_LANGFUSE_PROFILE: 'cloud',
      ETF_JAEGER_ENVIRONMENT: 'stage',
      ETF_LANGFUSE_PUBLIC_KEY: 'pk-lf-synthetic-public',
      ETF_LANGFUSE_SECRET_KEY: 'sk-lf-synthetic-secret'
    }),
    null
  );
});

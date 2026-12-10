import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import { prepareOwnerLangfuse } from '../src/gui-langfuse.mjs';
import { jaegerReceipts, receiptRetentionMs } from '../src/gui-jaeger-receipts.mjs';
import { withPostgresRuntimeScope } from '../src/postgres-async-transaction.mjs';
import { postgresOwnerScope } from '../src/postgres-owner-scope.mjs';

const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const trace = 'a'.repeat(32);
const workspace = randomUUID();
const env = {
  ETF_LANGFUSE_ENABLED: '1',
  ETF_LANGFUSE_PROFILE: 'jaeger',
  ETF_JAEGER_OTLP_PORT: '4318',
  ETF_LANGFUSE_TRACE_SALT: 'trace-synthetic-identifier-salt-only-do-not-use'
};

test('a lost hosted receipt database never opens a local one', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'jaeger-hosted-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  t.mock.method(pg.Client.prototype, 'connect', async () => {
    throw new Error('fixture offline');
  });
  const exporter = prepareOwnerLangfuse(
    env,
    {},
    { workspace, connectionString: 'postgresql:///fixture' }
  );
  await assert.rejects(exporter.sweep(dir), { code: 'POSTGRES_UNAVAILABLE' });
  assert.deepEqual(await readdir(dir), []);
});

test(
  'Jaeger deduplicates by hosted workspace across connections and retention cutoffs',
  {
    skip: connectionString
      ? false
      : 'requires a disposable PostgreSQL fixture with postgres-jaeger-receipts.sql'
  },
  async () => {
    let time = Date.now();
    const now = () => time;
    const binding = { workspace, connectionString };
    const scope = postgresOwnerScope({ workspace, namespace: 'jaeger-export' }, 'telemetry');
    const inspect = (sql) =>
      withPostgresRuntimeScope(connectionString, { scope }, ({ query }) => query(sql));
    const load = () => jaegerReceipts(now, binding);
    // No project directory, even for initialization. Each handle uses its own connection.
    await prepareOwnerLangfuse(env, { now }, binding).sweep();
    assert.equal(await load().begin(undefined, trace, time - 1), false);
    const admitted = ++time;
    const claims = await Promise.all([
      load().begin(undefined, trace, admitted),
      load().begin(undefined, trace, admitted)
    ]);
    assert.deepEqual(claims.sort(), [false, true]);
    await load().settle(undefined, trace, 'transport-accepted');
    await load().settle(undefined, trace, 'rejected');
    const read = async () =>
      (await inspect('SELECT state FROM open_etf_runtime.jaeger_receipt')).rows;
    assert.deepEqual(await read(), [{ state: 'transport-accepted' }]);
    assert.equal((await inspect('DELETE FROM open_etf_runtime.jaeger_receipt')).rowCount, 0);
    const other = jaegerReceipts(now, { ...binding, workspace: randomUUID() });
    assert.equal(await other.begin(undefined, trace, admitted), true);
    time += receiptRetentionMs;
    await load().sweep();
    assert.deepEqual(await read(), []);
    assert.equal(await load().begin(undefined, trace, admitted), false);
    time = admitted + 100;
    assert.equal(await load().begin(undefined, trace, time), false);
  }
);

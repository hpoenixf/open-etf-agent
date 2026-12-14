import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { promisify } from 'node:util';
import { createPostgresJaegerReceipts } from '../../src/gui-host/jaeger-receipts-postgres.mts';
import { maxReceipts, receiptRetentionMs } from '../../src/gui-host/jaeger-receipt-contract.mts';
import { withPostgresRuntimeScope } from '../../src/postgres/async-transaction.mts';
import { postgresOwnerScope } from '../../src/postgres/owner-scope.mts';

const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;
assert.ok(connectionString, 'requires a provisioned disposable PostgreSQL runtime');
const mode = process.argv[2];
assert.ok(['missing-addon', 'ready'].includes(mode));
const exec = promisify(execFile);
const start = Date.parse('2027-01-02T00:00:00Z');
const key = (n) => n.toString(16).padStart(32, '0');
const build = (workspace, now) =>
  createPostgresJaegerReceipts({ workspace, connectionString, identity: 'a'.repeat(64) }, now);
function scope(workspace, callback) {
  return withPostgresRuntimeScope(
    connectionString,
    { scope: postgresOwnerScope({ workspace, namespace: 'owner' }, 'jaeger-receipts') },
    callback
  );
}
const records = (workspace) =>
  scope(
    workspace,
    async (tx) =>
      (
        await tx.query(
          'SELECT slot, trace_id, recorded, state FROM jaeger_receipt_slots ORDER BY slot'
        )
      ).rows
  );

if (mode === 'missing-addon') {
  test('ordinary runtime DB does not claim an optional Jaeger ledger', async () => {
    const port = build(randomUUID(), () => start);
    await assert.rejects(port.initializeFresh(), { code: 'JAEGER_RECEIPT_SCHEMA_REQUIRED' });
    await assert.rejects(port.begin(key(1), start), { code: 'JAEGER_RECEIPT_SCHEMA_REQUIRED' });
  });
} else {
  test('start closed until explicit initialization; atomic claim and tenant isolation', async () => {
    const a = randomUUID(),
      b = randomUUID();
    const first = build(a, () => start),
      second = build(b, () => start);
    await assert.rejects(first.begin(key(1), start), { code: 'JAEGER_RECEIPT_BINDING_REQUIRED' });
    await assert.rejects(first.sweep(), { code: 'JAEGER_RECEIPT_BINDING_REQUIRED' });
    await Promise.all([first.initializeFresh(), second.initializeFresh()]);
    assert.deepEqual(
      (await Promise.all([first.begin(key(1), start), first.begin(key(1), start)])).sort(),
      [false, true]
    );
    assert.deepEqual(await records(b), []);
    assert.equal(await second.begin(key(1), start), true);
    await second.settle(key(1), 'transport-accepted');
    assert.equal((await records(a))[0].state, 'unknown');
    assert.equal((await records(b))[0].state, 'transport-accepted');
    await assert.rejects(
      scope(b, (tx) => tx.query('DELETE FROM jaeger_receipt_slots')),
      { code: 'POSTGRES_SQL_42501' }
    );
  });

  test('a worker that exits after committing an unknown receipt cannot be followed by a redispatch', async () => {
    const workspace = randomUUID();
    const port = build(workspace, () => start);
    await port.initializeFresh();
    const url = new URL('../../src/gui-host/jaeger-receipts-postgres.mts', import.meta.url);
    const child = await exec(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import { createPostgresJaegerReceipts } from ${JSON.stringify(url.href)};
      const port = createPostgresJaegerReceipts({
        workspace: process.env.FIXTURE_WORKSPACE, connectionString: process.env.OPEN_ETF_TEST_POSTGRES_URL, identity: 'a'.repeat(64)
      }, () => ${start});
      if (!await port.begin('${key(2)}', ${start})) process.exitCode = 1;
      // End before there is any transport settlement.
    `
      ],
      {
        env: { OPEN_ETF_TEST_POSTGRES_URL: connectionString, FIXTURE_WORKSPACE: workspace },
        timeout: 12000
      }
    );
    assert.equal(child.stdout, '');
    assert.equal(child.stderr, '');
    const cold = build(workspace, () => start + 10);
    await cold.initializeFresh(); // does not move the original lower bound.
    assert.equal(await cold.begin(key(2), start), false);
    assert.equal((await records(workspace))[0].state, 'unknown');
    await cold.settle(key(2), 'partial');
    await cold.settle(key(2), 'transport-accepted');
    assert.equal((await records(workspace))[0].state, 'partial');
    assert.equal(await cold.begin(key(3), start), true);
  });

  test('clock rollback is held; retention clears payload and only recycles an expired slot for a fresh admission', async () => {
    const workspace = randomUUID();
    let time = start,
      port = build(workspace, () => time);
    await port.initializeFresh();
    assert.equal(await port.begin(key(4), time), true);
    time += 1000;
    assert.equal(await port.begin(key(5), time), true);
    time -= 1;
    assert.equal(await port.begin(key(6), time), false);
    time = start + receiptRetentionMs;
    await port.sweep();
    assert.deepEqual(await records(workspace), [
      { slot: 1, trace_id: null, recorded: null, state: null },
      { slot: 2, trace_id: key(5), recorded: start + 1000, state: 'unknown' }
    ]);
    assert.equal(await port.begin(key(4), start), false);
    assert.equal(await port.begin(key(6), time), true);
    assert.equal((await records(workspace))[0].trace_id, key(6));
  });

  test('schema refuses unbounded growth; the runtime can reuse but cannot delete', async () => {
    const workspace = randomUUID();
    let time = start;
    const port = build(workspace, () => time);
    await port.initializeFresh();
    await scope(workspace, async (tx) => {
      await tx.query(
        "INSERT INTO jaeger_receipt_slots(slot, trace_id, recorded, state) SELECT i, lpad(to_hex(i),32,'0'), $1, 'unknown' FROM generate_series(1,$2::integer) i",
        [start, maxReceipts]
      );
      await tx.query('UPDATE jaeger_receipt_clock SET allocated=$1', [maxReceipts]);
    });
    assert.equal(await port.begin(key(maxReceipts + 1), time), false);
    time += receiptRetentionMs;
    await port.sweep();
    assert.equal(await port.begin(key(maxReceipts + 1), time), true);
    const {
      rows: [counts]
    } = await scope(workspace, (tx) =>
      tx.query('SELECT count(*) AS slots, count(trace_id) AS used FROM jaeger_receipt_slots')
    );
    assert.deepEqual(counts, { slots: maxReceipts, used: 1 });
  });
}

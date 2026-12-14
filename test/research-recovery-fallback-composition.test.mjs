import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import * as admission from '../src/admission/owner.mts';
import { GO_DEEPSEEK_MODEL } from '../src/providers/chat.mts';

// This is an explicit integration gate, not a claim that the independent .124
// candidate owns or ships the separate .123 route implementation.
const enabled =
  process.env.V124_TEST_ISOLATED === '1' &&
  typeof admission.projectSettledModelRejection === 'function';
const execute = promisify(execFile);
const worker = new URL('./fixtures/research-recovery-worker.mjs', import.meta.url).pathname;
let admin;
before(async () => {
  if (!enabled) return;
  const url = new URL(process.env.V124_TEST_ADMIN_URL);
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.pathname, '/v124_delivery_fixture');
  admin = new pg.Client({ connectionString: url.href });
  await admin.connect();
  for (const [table, file] of [
    ['schema_version', 'postgres-runtime.sql'],
    ['research_delivery_parts', 'postgres-research-delivery.sql']
  ]) {
    const { rows } = await admin.query('SELECT to_regclass($1) AS present', [
      'open_etf_runtime.' + table
    ]);
    if (rows[0].present !== null) continue;
    const sql = (await readFile(new URL('../scripts/deploy/' + file, import.meta.url), 'utf8'))
      .replace(/^\\set ON_ERROR_STOP on\r?\n/m, '')
      .replaceAll(':"runtime_role"', '"v124_runtime_fixture"');
    await admin.query(sql);
  }
});
after(async () => {
  await admin?.end();
});
async function command(directory, action, scenario) {
  const { stdout, stderr } = await execute(
    process.execPath,
    [worker, directory, action, scenario],
    { maxBuffer: 8 * 1024 * 1024 }
  );
  assert.equal(stderr, '');
  const lines = stdout.trim().split('\n').map(JSON.parse);
  assert.equal(lines.length, 1);
  assert.notEqual(lines[0].kind, 'error');
  return lines[0];
}

for (const [scenario, outcome, ticket, reason] of [
  ['fallback-rejected', 'settled', 'completed', 'already-terminal'],
  ['fallback-stream', 'unknown', 'unknown', 'terminal-outcome-unknown']
])
  test(
    `composed .18/.23 preserves committed PDF/chart section after ${scenario} with no alternate POST or cold replay`,
    { skip: !enabled },
    async (t) => {
      const directory = await mkdtemp(join(tmpdir(), 'v124-fallback-composition-'));
      t.after(() => rm(directory, { recursive: true, force: true }));
      await command(directory, 'submit', scenario);
      const first = await command(directory, 'work', scenario);
      assert.equal(first.result.run.status, 'failed');
      assert.equal(first.result.run.snapshot.gatewayOutcome, outcome);
      assert.equal(first.parts.length, 1);
      assert.deepEqual(
        first.parts[0].content.citations.map((value) => value.source.page),
        [1, 3]
      );
      assert.equal(first.parts[0].content.charts[0].value.view.chart, 'bar');
      assert.deepEqual(first.result.run.rootUsage, { model: 6, tool: 5 });
      assert.equal(first.tickets.length, 6);
      assert.equal(first.tickets.at(-1).state, ticket);
      const requests = await readFile(join(directory, 'wire-attempts.jsonl'));
      const wire = requests.toString().trim().split('\n').map(JSON.parse);
      assert.equal(wire.length, 6);
      assert.ok(wire.every((value) => value.model === GO_DEEPSEEK_MODEL));
      assert.ok(!JSON.stringify(first.parts).includes('Unsealed bytes'));
      for (let i = 0; i < 2; i++) {
        const cold = await command(directory, 'resume', scenario);
        assert.notEqual(cold.pid, first.pid);
        assert.equal(cold.kind, 'refused');
        assert.equal(cold.policy.reason, reason);
        assert.deepEqual(cold.parts, first.parts);
        assert.deepEqual(cold.run.rootUsage, first.result.run.rootUsage);
        assert.deepEqual(cold.tickets, first.tickets);
      }
      assert.ok((await readFile(join(directory, 'wire-attempts.jsonl'))).equals(requests));
    }
  );

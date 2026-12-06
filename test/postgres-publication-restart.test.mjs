import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const workerPath = fileURLToPath(
  new URL('./fixtures/postgres-publication-restart.mjs', import.meta.url)
);
const body = '已确认的合成回答。\nOriginal publication after restart.';

async function inProcess(phase, directory, workspace, runId) {
  await mkdir(directory);
  const args = [workerPath, phase, directory, workspace];
  if (runId) args.push(runId);
  const { stdout } = await execute(process.execPath, args, { timeout: 50_000 });
  return JSON.parse(stdout);
}

test(
  'PostgreSQL preserves one acknowledged publication across process and local session-directory replacement',
  {
    skip: process.env.OPEN_ETF_TEST_POSTGRES_URL
      ? false
      : 'requires an isolated PostgreSQL test database',
    timeout: 165_000
  },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'open-etf-pg-publication-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const workspace = 'publication-' + randomUUID();
    const first = await inProcess('publish', join(root, 'first'), workspace);
    assert.equal(first.modelCalls, 1);
    assert.equal(first.writes, 1);
    assert.equal(first.confirmations, 1);
    assert.equal(first.notifications, 1);
    assert.deepEqual(first.rootUsage, { model: 1, tool: 0 });
    const digest = createHash('sha256')
      .update(JSON.stringify({ type: 'text', text: body }))
      .digest('hex');
    assert.equal(first.receipt.payloadHash, digest);
    assert.equal(first.receipt.revision, 1);
    assert.deepEqual(first.revisions, [first.receipt]);

    const cold = await inProcess('reopen', join(root, 'cold'), workspace, first.runId);
    assert.equal(cold.runId, first.runId);
    assert.deepEqual(cold.receipt, first.receipt);
    assert.deepEqual(cold.revisions, first.revisions);
    assert.deepEqual(cold.rootUsage, first.rootUsage);
    assert.equal(cold.modelCalls, 0);
    assert.equal(cold.writes, 0);
    assert.equal(cold.confirmations, 0);
    assert.equal(cold.notifications, 0);

    const foreign = await inProcess(
      'other-workspace',
      join(root, 'foreign'),
      'publication-' + randomUUID(),
      first.runId
    );
    assert.deepEqual(foreign, { isolated: true });
    const files = await readdir(root, { recursive: true });
    assert.deepEqual(
      files.filter((name) => /\.(?:sqlite3?|db)(?:-(?:wal|shm|journal))?$/i.test(name)),
      []
    );
  }
);

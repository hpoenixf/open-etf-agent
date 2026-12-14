import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { PUBLICATION_BINDING } from '../src/artifacts/publication.mts';
import { run, submitRun } from '../src/composition/runtime.mts';
import { openSession } from '../src/session/owner.mts';

const driverFixture = fileURLToPath(
  new URL('./fixtures/postgres-lost-commit.cjs', import.meta.url)
);
const execute = promisify(execFile);
const runId = 'driver-commit-proof';
const answer = 'One synthetic publication after a lost database reply.';

function open(directory, workspace, time) {
  return openSession({
    directory,
    clock: () => time,
    leaseMs: 5_000,
    postgres: {
      workspace,
      namespace: 'commit-proof',
      connectionString: process.env.OPEN_ETF_TEST_POSTGRES_URL
    }
  });
}

function options(store, outputRoot, next) {
  return {
    question: 'Read back the original synthetic publication.',
    publication: true,
    outputRoot,
    gateway: { mode: 'fixture', next },
    limits: { maxRounds: 2, maxTools: 2, timeoutMs: 30_000 },
    durable: {
      store,
      runId,
      grantId: 'pg-driver-commit-proof',
      bindings: {
        gateway: {
          mode: 'fixture',
          provider: 'local',
          protocol: 'fixture@1',
          model: 'db-ack',
          version: '1'
        },
        adapters: [PUBLICATION_BINDING],
        plugins: []
      }
    }
  };
}

if (process.argv[2] === '--publish-with-lost-driver-ack') {
  const [, , , root, workspace, tick] = process.argv;
  const store = await open(join(root, 'writer'), workspace, Number(tick));
  let calls = 0;
  try {
    const initial = options(store, join(root, 'outputs'), async () => {
      calls += 1;
      return { kind: 'final', text: answer };
    });
    await submitRun(initial);
    // A writer losing its connection may return an interrupted result or reject.
    // Only the independent commit marker and cold database read can decide the outcome.
    try {
      await run(initial);
    } catch (error) {
      assert.match(error.code ?? '', /^POSTGRES_(?:ACK_UNKNOWN|UNAVAILABLE|OWNER_CLOSED)$/);
    }
    assert.equal(await readFile(process.env.OPEN_ETF_TEST_ACK_MARKER, 'utf8'), 'committed');
    assert.equal(calls, 1);
  } finally {
    await store.close();
  }
} else {
  test(
    'a real PG commit survives a lost driver acknowledgement without a second publication or dispatch',
    {
      skip: process.env.OPEN_ETF_TEST_POSTGRES_URL
        ? false
        : 'requires an isolated PostgreSQL test database',
      timeout: 100_000
    },
    async (t) => {
      const root = await realpath(await mkdtemp(join(tmpdir(), 'open-etf-pg-commit-')));
      t.after(() => rm(root, { recursive: true, force: true }));
      const workspace = 'driver-' + randomUUID();
      const tick = Date.now();
      await execute(
        process.execPath,
        [
          '--require',
          driverFixture,
          fileURLToPath(import.meta.url),
          '--publish-with-lost-driver-ack',
          root,
          workspace,
          String(tick)
        ],
        {
          env: { ...process.env, OPEN_ETF_TEST_ACK_MARKER: join(root, 'driver-committed') },
          timeout: 50_000
        }
      );

      const cold = await open(join(root, 'new-session'), workspace, tick + 6_000);
      try {
        const saved = await cold.publicationAsync(runId);
        assert.equal(saved.receipt.revision, 1);
        assert.equal(saved.content.text, answer);
        const digest = createHash('sha256')
          .update(JSON.stringify({ type: 'text', text: answer }))
          .digest('hex');
        assert.equal(saved.receipt.payloadHash, digest);
        assert.deepEqual((await cold.inspectAsync(runId)).rootUsage, { model: 1, tool: 0 });
        let calls = 0;
        const recovered = await run(
          options(cold, join(root, 'cold-outputs'), async () => {
            calls += 1;
            throw new Error('Unexpected cold dispatch');
          })
        );
        assert.equal(calls, 0);
        assert.equal(recovered.status, 'completed');
        assert.equal(recovered.answer, answer);
        assert.deepEqual(recovered.publication, saved.receipt);
        assert.deepEqual(
          (await cold.publicationRevisionsAsync(runId)).map((record) => record.receipt),
          [saved.receipt]
        );
        assert.deepEqual((await cold.inspectAsync(runId)).rootUsage, { model: 1, tool: 0 });
      } finally {
        await cold.close();
      }
    }
  );
}

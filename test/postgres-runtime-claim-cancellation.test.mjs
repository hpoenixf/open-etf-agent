import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { PUBLICATION_BINDING } from '../src/artifacts/publication.mts';
import { run, submitRun } from '../src/composition/runtime.mts';
import { openSession } from '../src/session/owner.mts';

const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;

for (const mode of ['missing', 'rebound', 'lost-ack', 'before-commit']) {
  test(
    'native root cancellation uses the original writer and reservation: ' + mode,
    { skip: !connectionString && 'requires isolated PostgreSQL', timeout: 25000 },
    async (t) => {
      const root = resolve('test-output');
      await mkdir(root, { recursive: true });
      const directory = await mkdtemp(join(root, 'pg-runtime-cancel-'));
      const options = {
        directory: join(directory, 'session'),
        leaseMs: 25000,
        postgres: { connectionString, workspace: randomUUID(), namespace: 'claim-cancel' }
      };
      let store, cold;
      t.after(async () => {
        cold?.close();
        store?.close();
        await rm(directory, { recursive: true, force: true });
      });
      store = await openSession(options);
      const command = new AbortController();
      const runId = 'original-reservation';
      let writer,
        fence,
        calls = 0,
        publications = 0,
        cancels = 0,
        redirected = 0;
      const forbidden = () => {
        redirected++;
        assert.fail('a native cancellation used a different writer or a synchronous method');
      };
      const wrapped = {
        ...store,
        async claimAsync(...args) {
          const claim = await store.claimAsync(...args);
          writer = { ...claim, read: forbidden };
          return writer;
        },
        cancel: forbidden,
        cancelAsync:
          mode === 'missing'
            ? undefined
            : async function (id) {
                assert.equal(this, wrapped);
                assert.equal(id, runId);
                cancels++;
                if (mode === 'before-commit')
                  throw new Error('synthetic cancellation not committed');
                const saved = await store.cancelAsync(id);
                if (mode === 'lost-ack') throw new Error('synthetic acknowledgement lost');
                return saved;
              }
      };
      const input = {
        question: 'Cancel at the first synthetic model reservation.',
        outputRoot: join(directory, 'outputs'),
        publication: true,
        limits: { maxRounds: 2, maxTools: 2, timeoutMs: 30000 },
        gateway: {
          mode: 'fixture',
          async next() {
            calls++;
            queueMicrotask(() => command.abort());
            return new Promise(() => {});
          }
        },
        durable: {
          store,
          runId,
          owner: 'original-owner',
          grantId: 'original-grant',
          bindings: {
            gateway: {
              mode: 'fixture',
              provider: 'local',
              protocol: 'fixture@1',
              model: 'cancel-fixture',
              version: '1'
            },
            plugins: [],
            adapters: [PUBLICATION_BINDING]
          },
          onClaim(claim) {
            fence = claim.fence;
            if (mode === 'rebound') {
              writer.readAsync = forbidden;
              wrapped.cancelAsync = undefined;
            }
          },
          onPublication() {
            publications++;
          }
        }
      };
      const original = await submitRun(input);
      const pending = run({
        ...input,
        signal: command.signal,
        durable: { ...input.durable, store: wrapped }
      });
      if (mode === 'missing') {
        await assert.rejects(pending, { code: 'ASYNC_CHECKPOINT_UNAVAILABLE' });
        const rejected = await store.inspectAsync(runId);
        assert.equal(rejected.owner, null);
        assert.equal(rejected.status, 'active');
        assert.deepEqual(rejected.snapshot, original.snapshot);
        assert.deepEqual(rejected.rootUsage, { model: 0, tool: 0 });
        assert.deepEqual(
          { calls, cancels, publications, redirected },
          { calls: 0, cancels: 0, publications: 0, redirected: 0 }
        );
        return;
      }
      const result = await pending;
      const committed = mode !== 'before-commit';
      assert.deepEqual(
        { calls, cancels, publications, redirected },
        { calls: 1, cancels: 1, publications: 0, redirected: 0 }
      );
      assert.equal(result.runId, runId);
      assert.equal(result.answer, '');
      assert.equal(result.status, committed ? 'cancelled' : 'unconfirmed');
      assert.equal(result.code, committed ? 'CANCELLED' : 'CANCEL_COMMIT_UNCONFIRMED');
      cold = await openSession(options);
      const saved = await cold.inspectAsync(runId);
      assert.equal(saved.fence, fence);
      assert.equal(saved.owner, committed ? null : input.durable.owner);
      assert.equal(saved.status, committed ? 'cancelled' : 'active');
      assert.equal(saved.snapshot.phase, committed ? 'terminal' : 'model-reserved');
      assert.equal(saved.snapshot.gatewayOutcome, 'unknown');
      assert.deepEqual(saved.rootUsage, { model: 1, tool: 0 });
      if (!committed) {
        await assert.rejects(
          run({ ...input, durable: { ...input.durable, store: cold, owner: 'contender' } }),
          { code: 'LEASE_BUSY' }
        );
        assert.equal(calls, 1);
      }
    }
  );
}

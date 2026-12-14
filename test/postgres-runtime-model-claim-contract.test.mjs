import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { PUBLICATION_BINDING } from '../src/artifacts/publication.mts';
import { run, submitRun } from '../src/composition/runtime.mts';
import { openSession } from '../src/session/owner.mts';

const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const body = 'An original synthetic answer after native contract recovery.';

for (const absent of [
  'reserveAsync',
  'checkpointAsync',
  'finishAsync',
  'releaseAsync',
  'renewAsync',
  'readAsync',
  'rejectProposalGroupAsync'
]) {
  test(
    'native Runtime refuses an incomplete model claim before dispatch: ' + absent,
    { skip: !connectionString && 'requires isolated PostgreSQL', timeout: 25000 },
    async (t) => {
      const root = resolve('test-output');
      await mkdir(root, { recursive: true });
      const directory = await mkdtemp(join(root, 'pg-runtime-model-claim-'));
      const sessionOptions = {
        directory: join(directory, 'session'),
        leaseMs: 25000,
        postgres: { connectionString, workspace: randomUUID(), namespace: 'model-claim-effects' }
      };
      let store, cold;
      t.after(async () => {
        cold?.close();
        store?.close();
        await rm(directory, { recursive: true, force: true });
      });
      store = await openSession(sessionOptions);
      let calls = 0,
        publications = 0,
        asyncReleases = 0,
        syncAttempts = 0,
        originalClaim;
      const runId = 'original-model-run';
      const input = {
        question: 'Return the synthetic answer under the original authorization.',
        outputRoot: join(directory, 'outputs'),
        publication: true,
        limits: { maxRounds: 2, maxTools: 2, timeoutMs: 30000 },
        gateway: {
          mode: 'fixture',
          async next() {
            calls++;
            return { kind: 'final', text: body };
          }
        },
        durable: {
          store,
          runId,
          owner: 'original-owner',
          grantId: 'original-model-grant',
          bindings: {
            gateway: {
              mode: 'fixture',
              provider: 'local',
              protocol: 'fixture@1',
              model: 'claim-effect-fixture',
              version: '1'
            },
            plugins: [],
            adapters: [PUBLICATION_BINDING]
          },
          onPublication() {
            publications++;
          }
        }
      };
      const original = await submitRun(input);
      assert.equal(original.runId, runId);
      assert.equal(store.checkpointAccess, 'postgres-async@1');
      const forbidden = () => {
        syncAttempts++;
        assert.fail('a native model claim used a synchronous mutation');
      };
      const incomplete = {
        ...store,
        claim: forbidden,
        async claimAsync(...args) {
          originalClaim = await store.claimAsync(...args);
          return {
            ...originalClaim,
            reserve: forbidden,
            read: forbidden,
            rejectProposalGroup: forbidden,
            checkpoint: forbidden,
            finish: forbidden,
            release: forbidden,
            renew: forbidden,
            async releaseAsync() {
              asyncReleases++;
              return originalClaim.releaseAsync();
            },
            [absent]: undefined
          };
        }
      };
      await assert.rejects(run({ ...input, durable: { ...input.durable, store: incomplete } }), {
        code: 'ASYNC_CHECKPOINT_UNAVAILABLE'
      });
      assert.deepEqual(
        { calls, publications, syncAttempts },
        {
          calls: 0,
          publications: 0,
          syncAttempts: 0
        }
      );
      const rejected = await store.inspectAsync(runId);
      assert.deepEqual(rejected.definition, original.definition);
      assert.deepEqual(rejected.snapshot, original.snapshot);
      assert.deepEqual(rejected.rootUsage, { model: 0, tool: 0 });
      assert.equal(rejected.status, 'active');
      assert.equal(rejected.rootId, original.rootId);
      if (absent === 'releaseAsync') {
        assert.equal(asyncReleases, 0);
        assert.equal(rejected.owner, 'original-owner');
        assert.ok(rejected.leaseUntil > 0);
        await assert.rejects(
          run({ ...input, durable: { ...input.durable, owner: 'contending-owner' } }),
          { code: 'LEASE_BUSY' }
        );
        assert.equal(calls, 0);
        // Test cleanup using the original native claim, not a fallback available
        // to Runtime. The production attempt retained the exact original lease.
        assert.equal(await originalClaim.releaseAsync(), true);
      } else {
        assert.equal(asyncReleases, 1);
        assert.equal(rejected.owner, null);
        assert.equal(rejected.leaseUntil, 0);
      }
      const resumed = await run(input);
      assert.equal(resumed.runId, runId);
      assert.equal(resumed.status, 'completed');
      assert.equal(resumed.answer, body);
      assert.deepEqual(resumed.rootUsage, { model: 1, tool: 0 });
      assert.equal(calls, 1);
      assert.equal(publications, 1);
      cold = await openSession(sessionOptions);
      const reopened = await run({ ...input, durable: { ...input.durable, store: cold } });
      assert.equal(reopened.runId, runId);
      assert.deepEqual(reopened.publication, resumed.publication);
      assert.deepEqual(reopened.rootUsage, resumed.rootUsage);
      assert.deepEqual(
        await cold.confirmPublicationAsync(resumed.publication),
        await store.confirmPublicationAsync(resumed.publication)
      );
      assert.equal(calls, 1);
      assert.equal(publications, 1);
      assert.equal(syncAttempts, 0);
    }
  );
}

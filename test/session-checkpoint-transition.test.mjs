import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { PUBLICATION_BINDING } from '../src/artifacts/publication.mts';
import { run } from '../src/composition/runtime.mts';
import { openSession } from '../src/session/owner.mts';

const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;
for (const native of [false, true]) {
  test(
    (native ? 'PostgreSQL' : 'local') +
      ' Session checks the original report at commit and consumption before writing',
    { skip: native && !connectionString && 'requires isolated PostgreSQL' },
    async (t) => {
      await mkdir('test-output', { recursive: true });
      const directory = await mkdtemp(resolve('test-output/checkpoint-transition-'));
      const store = await openSession({
        directory,
        leaseMs: 30000,
        ...(native
          ? { postgres: { connectionString, workspace: randomUUID(), namespace: 'transition' } }
          : {})
      });
      t.after(async () => {
        store.close();
        await rm(directory, { recursive: true, force: true });
      });
      const phases = [];
      function observe(claim) {
        const write = (state) => (native ? claim.checkpointAsync(state) : claim.checkpoint(state));
        const read = () => (native ? claim.readAsync() : claim.read());
        return {
          ...claim,
          async [native ? 'checkpointAsync' : 'checkpoint'](state) {
            const committed = state.phase === 'result-committed';
            const delivery = committed ? state.result : state.messages.at(-1)?.result;
            if ((!committed && state.phase !== 'result-consumed') || !delivery?.deliveryAssessment)
              return write(state);
            const before = await read();
            const changed = structuredClone(state);
            if (committed) changed.rounds++;
            else changed.messages.at(-1).callId = 'different-call';
            await assert.rejects(async () => write(changed), {
              code: 'REPORT_DELIVERY_TRANSITION'
            });
            const after = await read();
            assert.deepEqual(after.snapshot, before.snapshot);
            assert.deepEqual(after.rootUsage, before.rootUsage);
            assert.equal(after.fence, before.fence);

            // The caller may reuse its work buffer as soon as the encoder has
            // taken a snapshot. Validation must use those same frozen bytes.
            const buffer = structuredClone(state);
            const pending = write(buffer);
            if (committed) buffer.rounds++;
            else buffer.messages.length = 0;
            const saved = await pending;
            assert.deepEqual(saved.snapshot, state);
            phases.push(state.phase);
            return saved;
          }
        };
      }
      const observed = native
        ? { ...store, claimAsync: async (...args) => observe(await store.claimAsync(...args)) }
        : { ...store, claim: (...args) => observe(store.claim(...args)) };
      let calls = 0;
      const result = await run({
        question: 'Report a synthetic source.',
        outputRoot: join(directory, 'runs'),
        requireReport: true,
        publication: true,
        limits: { maxRounds: 3, maxTools: 3, timeoutMs: 30000 },
        gateway: {
          mode: 'fixture',
          next({ messages }) {
            calls++;
            if (calls === 1)
              return {
                kind: 'calls',
                calls: [
                  { id: 'read', name: 'read_page', arguments: { documentId: 'atlas-a', page: 1 } }
                ]
              };
            const source = messages.find((m) => m.callId === 'read').result.value.sourceId;
            return {
              kind: 'calls',
              calls: [
                {
                  id: 'save',
                  name: 'save_report',
                  arguments: { text: 'Unverified calculation [C1].', sourceIds: [source] }
                }
              ]
            };
          }
        },
        durable: {
          store: observed,
          ...(native ? { checkpointAccess: 'postgres-async@1' } : {}),
          grantId: 'transition',
          bindings: {
            gateway: {
              mode: 'fixture',
              provider: 'local',
              protocol: 'fixture@1',
              model: 'transition',
              version: '1'
            },
            adapters: [PUBLICATION_BINDING],
            plugins: []
          }
        }
      });
      assert.deepEqual(phases, ['result-committed', 'result-consumed'], result.code);
      assert.ok(result.publication);
      assert.equal(calls, 2);
      assert.deepEqual(result.rootUsage, { model: 2, tool: 1 });
    }
  );
}

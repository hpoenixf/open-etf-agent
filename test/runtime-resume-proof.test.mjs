import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { projectModelReservation, run, submitRun } from '../src/composition/runtime.mts';
import { openSession } from '../src/session/owner.mts';
import { sha256 } from '../src/artifacts/source.mts';
import {
  assertSameRecoveredRun,
  createModelReservationAuthority,
  verifyRecoveredCorrectionHistory
} from '../src/runtime/recovery-proof.mts';

const expectedRoot = { rootId: 'root', runId: 'run', owner: 'lease', fence: 3 };
const originalRef = 'result:sha256:' + 'a'.repeat(64);

test('a distinct factory and copies cannot forge the production Runtime receipt', () => {
  const issuer = createModelReservationAuthority();
  const foreign = createModelReservationAuthority();
  const input = {
    ...expectedRoot,
    rootUsage: { model: 2 },
    snapshot: {
      phase: 'model-reserved',
      rounds: 1,
      purpose: 'compaction',
      working: { hash: 'must not select' },
      summaryRequest: { hash: 'summary basis' }
    }
  };
  const receipt = issuer.mint(input);
  assert.ok(Object.isFrozen(receipt));
  assert.deepEqual(issuer.project(receipt), {
    ...expectedRoot,
    modelOrdinal: 2,
    round: 1,
    purpose: 'compaction',
    inputHash: 'summary basis'
  });
  assert.equal(issuer.project({ ...receipt }), null);
  assert.equal(issuer.project(structuredClone(receipt)), null);
  assert.equal(foreign.project(receipt), null);
  assert.equal(projectModelReservation(receipt), null);
  assert.equal(projectModelReservation(null), null);
});

test('recovery comparison uses every original binding and cannot mutate either side', () => {
  const original = {
    bindings: { adapter: 'fixture' },
    grantId: 'grant',
    question: 'original',
    limits: { rounds: 2 },
    config: { publication: true }
  };
  const saved = JSON.stringify(original);
  assertSameRecoveredRun(original, structuredClone(original), JSON.stringify);
  for (const [key, value] of Object.entries({
    bindings: {},
    grantId: 'other',
    question: 'changed',
    limits: { rounds: 3 },
    config: {}
  })) {
    assert.throws(
      () => assertSameRecoveredRun(original, { ...original, [key]: value }, JSON.stringify),
      { code: 'RUN_BINDINGS_MISMATCH' }
    );
  }
  assert.equal(JSON.stringify(original), saved);
});

test('recovered original-read correction is exact, and an earlier report partial effect excludes it', () => {
  const user = { role: 'user', content: 'synthetic input' };
  const before = {
    id: 'bad',
    name: 'read_result',
    arguments: { resultRef: originalRef, selection: [1] }
  };
  const repaired = { id: 'retry', name: 'read_result', arguments: { resultRef: originalRef } };
  const rejection = {
    role: 'tool',
    callId: before.id,
    result: {
      validation: { schemaVersion: 'builtin-original-read-validation@1', resultRef: originalRef }
    }
  };
  const observed = [];
  const host = {
    verifyGroupRejections() {
      assert.fail('not a group refusal');
    },
    correctionEligible(call, result) {
      observed.push([call.id, result.validation?.resultRef]);
      return call.id === before.id && result.validation?.resultRef === originalRef;
    }
  };
  const state = {
    messages: [
      user,
      { role: 'assistant', calls: [before] },
      rejection,
      { role: 'assistant', calls: [repaired] }
    ],
    corrections: 1
  };
  const bytes = JSON.stringify(state);
  verifyRecoveredCorrectionHistory(state, host);
  assert.deepEqual(observed, [[before.id, originalRef]]);
  assert.equal(JSON.stringify(state), bytes);
  const forge = structuredClone(state);
  forge.messages[3].calls[0].arguments.resultRef = 'other';
  assert.throws(() => verifyRecoveredCorrectionHistory(forge, host), {
    code: 'RECOVERY_CORRECTION_MISMATCH'
  });
  const partial = structuredClone(state);
  partial.messages[2].result.partialPaths = ['report.md'];
  assert.throws(() => verifyRecoveredCorrectionHistory(partial, host), {
    code: 'RECOVERY_CORRECTION_MISMATCH'
  });
});

for (const mode of ['settled', 'unknown'])
  test(
    'real durable Runtime reserves before dispatch and reopens without replay: ' + mode,
    async (t) => {
      const output = resolve('test-output');
      await mkdir(output, { recursive: true });
      const dir = await mkdtemp(join(output, 'typed-resume-proof-'));
      const dbOptions = { directory: join(dir, 'session'), leaseMs: 5000 };
      let store = await openSession(dbOptions);
      t.after(async () => {
        store?.close();
        await rm(dir, { recursive: true, force: true });
      });
      let calls = 0;
      let atDispatch;
      let actualProof;
      const runId = 'run-with-typed-proof';
      const durable = () => ({
        store,
        runId,
        grantId: 'synthetic-grant',
        bindings: {
          gateway: {
            mode: 'fixture',
            provider: 'synthetic',
            protocol: 'fixture@1',
            model: 'test-model',
            version: '1'
          },
          plugins: [],
          adapters: [{ id: 'publication', version: 'publication@1' }]
        }
      });
      const options = () => ({
        question: 'Verify the original synthetic request.',
        outputRoot: join(dir, 'outputs'),
        publication: true,
        gateway: {
          mode: 'fixture',
          admission: 'shared-admission@1',
          async next({ reservation, messages }) {
            calls++;
            const stored = store.inspect(runId);
            atDispatch = stored;
            actualProof = projectModelReservation(reservation);
            assert.equal(stored.snapshot.phase, 'model-reserved');
            assert.deepEqual(actualProof, {
              rootId: stored.rootId,
              runId,
              owner: stored.owner,
              fence: stored.fence,
              modelOrdinal: stored.rootUsage.model,
              round: stored.snapshot.rounds,
              inputHash: sha256(JSON.stringify(messages))
            });
            assert.equal(projectModelReservation(actualProof), null);
            if (mode === 'unknown') throw Error('Synthetic transport interrupted after reserve');
            return { kind: 'final', text: 'Synthetic committed answer.' };
          }
        },
        durable: durable()
      });
      await submitRun(options());
      const first = await run(options());
      const coldBefore = store.inspect(runId);
      assert.ok(actualProof);
      assert.equal(atDispatch.snapshot.gatewayOutcome, 'unknown');
      assert.equal(calls, 1);
      assert.equal(coldBefore.rootUsage.model, 1);
      assert.equal(first.status, mode === 'settled' ? 'completed' : 'failed');
      assert.equal(first.gatewayOutcome, mode);
      const publication = store.publication(runId);
      if (mode === 'settled') {
        assert.equal(first.answer, 'Synthetic committed answer.');
        assert.deepEqual(first.publication, publication.receipt);
      } else {
        assert.equal(first.answer, '');
        assert.equal(publication, null);
      }

      store.close();
      store = await openSession(dbOptions);
      assert.deepEqual(await run(options()), first);
      assert.deepEqual(store.inspect(runId), coldBefore);
      assert.deepEqual(store.publication(runId), publication);
      assert.equal(calls, 1);
    }
  );

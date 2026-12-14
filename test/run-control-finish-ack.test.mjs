import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { run } from '../src/composition/runtime.mts';
import { openSession } from '../src/session/owner.mts';
import { decideRunControl } from '../src/runtime/run-control.mts';

const body = '已发布的原始正文。\nOriginal canonical body.';
const bindings = {
  gateway: {
    mode: 'fixture',
    provider: 'local',
    protocol: 'fixture@1',
    model: 'finish-ack',
    version: '1'
  },
  plugins: [],
  adapters: [{ id: 'publication', version: 'publication@1' }]
};
const cut = () =>
  Object.assign(new Error('Synthetic acknowledgment loss'), { code: 'FIXTURE_FINISH_ACK_ERROR' });

test('Run Control does not preserve merely because some terminal state was observed', () => {
  for (const proof of [
    undefined,
    null,
    true,
    { kind: 'some-finish', status: 'completed' },
    { kind: 'same-fence-finish-committed', status: 'cancelled' }
  ]) {
    assert.deepEqual(decideRunControl({ kind: 'finish-ack-missing', proof }), {
      action: 'unconfirmed',
      reason: 'FINISH_COMMIT_UNCONFIRMED'
    });
  }
  assert.deepEqual(
    decideRunControl({
      kind: 'finish-ack-missing',
      proof: { kind: 'same-fence-finish-committed', status: 'completed' }
    }),
    { action: 'preserve', reason: 'FINISH_COMMIT_VERIFIED' }
  );
});

for (const mode of ['lost-after-commit', 'before-write', 'mismatched-readback']) {
  test('real SQLite finish observation: ' + mode, { timeout: 8000 }, async (t) => {
    await mkdir('test-output', { recursive: true });
    const directory = await mkdtemp(resolve('test-output/finish-ack-'));
    let store = await openSession({ directory });
    t.after(async () => {
      store?.close();
      await rm(directory, { recursive: true, force: true });
    });
    let calls = 0,
      writes = 0,
      proofs = 0,
      releases = 0,
      publications = 0,
      checked,
      originalClaim;
    const counters = () => ({ calls, writes, proofs, releases, publications });
    const wrapped = {
      ...store,
      claim(...args) {
        originalClaim = store.claim(...args);
        const claim = originalClaim;
        return {
          ...claim,
          finish(expected) {
            checked = structuredClone(expected);
            writes++;
            if (mode !== 'before-write') claim.finish(expected);
            throw cut();
          },
          confirmTerminalFinish(expected) {
            proofs++;
            return claim.confirmTerminalFinish(
              mode === 'mismatched-readback'
                ? { ...expected, rounds: expected.rounds + 1 }
                : expected
            );
          },
          publish(...args) {
            publications++;
            return claim.publish(...args);
          },
          release() {
            releases++;
            return claim.release();
          }
        };
      }
    };
    const options = {
      question: 'Read exact original body after finish acknowledgment fault.',
      publication: true,
      outputRoot: join(directory, 'outputs'),
      limits: { maxRounds: 2, maxTools: 2, timeoutMs: 30000 },
      gateway: {
        mode: 'fixture',
        async next() {
          calls++;
          return { kind: 'final', text: body };
        }
      },
      durable: { store: wrapped, grantId: 'finish-ack-grant', bindings }
    };
    const result = await run(options);
    assert.equal(result.answer, body);
    assert.equal(result.status, mode === 'lost-after-commit' ? 'completed' : 'failed');
    assert.equal(result.code, mode === 'lost-after-commit' ? null : 'FIXTURE_FINISH_ACK_ERROR');
    assert.deepEqual(counters(), {
      calls: 1,
      writes: 1,
      proofs: 1,
      releases: mode === 'lost-after-commit' ? 0 : 1,
      publications: 1
    });
    const persisted = store.inspect(result.runId);
    assert.equal(persisted.fence, originalClaim.fence);
    assert.equal(persisted.owner, null);
    assert.equal(persisted.leaseUntil, 0);
    assert.equal(persisted.status, mode === 'before-write' ? 'active' : 'completed');
    assert.equal(originalClaim.confirmTerminalFinish({ ...checked, answer: 'corrupt body' }), null);
    assert.equal(store.confirmPublication(result.publication).content.text, body);
    assert.equal(store.publicationRevisions(result.runId).length, 1);
    const counts = { ...counters() };
    store.close();
    store = await openSession({ directory });
    assert.equal(store.confirmPublication(result.publication).content.text, body);
    if (mode !== 'before-write') {
      const cold = await run({
        ...options,
        durable: { ...options.durable, store, runId: result.runId }
      });
      assert.equal(cold.status, 'completed');
      assert.equal(cold.answer, body);
      assert.deepEqual(cold.publication, result.publication);
    }
    assert.deepEqual(counters(), counts);
  });
}

for (const mode of ['committed', 'ack-lost-after-commit', 'ack-unknown-active', 'known-rejected']) {
  test('async terminal control uses only the matching adapter: ' + mode, async (t) => {
    await mkdir('test-output', { recursive: true });
    const directory = await mkdtemp(resolve('test-output/finish-async-control-'));
    const store = await openSession({ directory });
    t.after(async () => {
      store.close();
      await rm(directory, { recursive: true, force: true });
    });
    const counts = { model: 0, publish: 0, finish: 0, proof: 0, release: 0 };
    const forbidden = () => assert.fail('async terminal control used the synchronous adapter');
    const afterCommit = mode === 'committed' || mode === 'ack-lost-after-commit';
    const claimed = {
      ...store,
      // This is SQLite plus a contract adapter, not a PostgreSQL qualification.
      async claimAsync(...args) {
        const claim = store.claim(...args);
        return {
          ...claim,
          async readAsync() {
            return claim.read();
          },
          async renewAsync() {
            return claim.renew();
          },
          async checkpointAsync(value) {
            return claim.checkpoint(value);
          },
          async reserveAsync(...args) {
            return claim.reserve(...args);
          },
          // This fixture declares a native claim but the gateway is final-only.
          // Expose the required tool-group capability and fail if it is invoked.
          rejectProposalGroup: forbidden,
          async rejectProposalGroupAsync() {
            assert.fail('final-only gateway attempted to reject a tool group');
          },
          async publishAsync(prepared) {
            counts.publish++;
            return claim.publish(prepared);
          },
          async confirmInitialPublicationAsync(prepared) {
            return claim.confirmInitialPublication(prepared);
          },
          finish: forbidden,
          release: forbidden,
          confirmTerminalFinish: forbidden,
          async finishAsync(expected) {
            counts.finish++;
            if (afterCommit) claim.finish(expected);
            if (mode !== 'committed')
              throw Object.assign(new Error('synthetic terminal fault'), {
                code: mode === 'known-rejected' ? 'KNOWN_REJECTED' : 'POSTGRES_ACK_UNKNOWN'
              });
          },
          async confirmTerminalFinishAsync(expected) {
            counts.proof++;
            return claim.confirmTerminalFinish(expected);
          },
          async releaseAsync() {
            counts.release++;
            return claim.release();
          }
        };
      },
      async confirmPublicationAsync(receipt) {
        return store.confirmPublication(receipt);
      }
    };
    const value = await run({
      question: 'Read the original preserved synthetic answer.',
      publication: true,
      outputRoot: join(directory, 'outputs'),
      limits: { maxRounds: 2, maxTools: 2, timeoutMs: 30000 },
      gateway: {
        mode: 'fixture',
        async next() {
          counts.model++;
          return { kind: 'final', text: body };
        }
      },
      durable: {
        store: claimed,
        grantId: 'finish-async-control',
        owner: 'original',
        bindings,
        checkpointAccess: 'postgres-async@1'
      }
    });
    assert.equal(value.status, afterCommit ? 'completed' : 'failed');
    assert.equal(
      value.code,
      afterCommit ? null : mode === 'known-rejected' ? 'KNOWN_REJECTED' : 'POSTGRES_ACK_UNKNOWN'
    );
    assert.deepEqual(counts, {
      model: 1,
      publish: 1,
      finish: 1,
      proof: mode === 'committed' ? 0 : 1,
      release: mode === 'known-rejected' ? 1 : 0
    });
    const saved = store.inspect(value.runId);
    assert.equal(saved.status, afterCommit ? 'completed' : 'active');
    assert.equal(saved.owner, mode === 'ack-unknown-active' ? 'original' : null);
    assert.deepEqual(store.confirmPublication(value.publication).content.text, body);
    assert.equal(store.publicationRevisions(value.runId).length, 1);
  });
}

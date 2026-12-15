import assert from 'node:assert/strict';
import test from 'node:test';
import { preparePublication } from '../src/artifacts/publication.mts';
import {
  assertPublicationReady,
  bindClaimPublication,
  completeClaimPublication
} from '../src/runtime/claim-publication.mts';

const prepared = preparePublication({ runId: 'original', rootId: 'original', text: 'Original.' });
const receipt = Object.freeze({ revision: 1, payloadHash: prepared.payloadHash });
const lost = new Error('unknown commit');
const stale = new Error('old fence');

function fixture() {
  const log = [];
  const sync = () => {
    log.push('sync');
    assert.fail('native publication used a synchronous fallback');
  };
  const claim = {
    read: sync,
    publish: sync,
    confirmInitialPublication: sync,
    async publishAsync(value) {
      assert.equal(this, claim);
      assert.equal(value, prepared);
      log.push('publish');
      throw lost;
    },
    async confirmInitialPublicationAsync(value) {
      assert.equal(this, claim);
      assert.equal(value, prepared);
      log.push('prove');
      return { kind: 'same-fence-initial-publication-committed', receipt };
    },
    async readAsync() {
      assert.equal(this, claim);
      log.push('read');
    }
  };
  const store = {
    confirmPublication: sync,
    async confirmPublicationAsync(value) {
      assert.equal(this, store);
      assert.equal(value, receipt);
      log.push('confirm');
    }
  };
  const control = {
    signal: new AbortController().signal,
    acknowledgement: 'allow-initial-proof',
    checkpoint(value) {
      assert.equal(value, receipt);
      log.push('checkpoint');
    },
    clearDeadline: () => log.push('clear'),
    onPublication(event) {
      log.push('observe');
      event.receipt.revision = 99;
      throw new Error('delivery observation lost');
    },
    noteUnconfirmed: () => log.push('note')
  };
  const complete = async () =>
    completeClaimPublication(bindClaimPublication(claim, store, 'native-async'), prepared, control);
  return { claim, store, log, control, complete };
}

test('unsettled live work, recovered dispatch or unknown outcome vetoes publication', () => {
  const ready = { gatewayOutcome: 'settled', inFlight: null, unknownEffects: [] };
  assertPublicationReady(ready, false);
  assert.throws(() => assertPublicationReady(ready, true), { code: 'OUTCOME_UNKNOWN' });
  for (const state of [{ inFlight: {} }, { gatewayOutcome: 'unknown' }, { unknownEffects: [{}] }])
    assert.throws(() => assertPublicationReady({ ...ready, ...state }, false), {
      code: 'OUTCOME_UNKNOWN'
    });
});

test('native publication proves one write and rechecks original owners after observer failure', async () => {
  const { claim, store, control, complete, log } = fixture();
  const record = control.checkpoint;
  control.checkpoint = (value) => {
    record(value);
    claim.readAsync = store.confirmPublicationAsync = () => assert.fail('changed owner');
  };
  await complete();
  assert.deepEqual(log, [
    'publish',
    'prove',
    'checkpoint',
    'read',
    'confirm',
    'clear',
    'observe',
    'read',
    'confirm',
    'note',
    'read'
  ]);
});

test('an observer cannot mask a lost fence after the body was committed', async () => {
  const { claim, complete, log } = fixture();
  claim.readAsync = async () => {
    log.push('read');
    if (log.includes('observe')) throw stale;
  };
  await assert.rejects(complete, (error) => error === stale);
  assert.deepEqual(log, [
    'publish',
    'prove',
    'checkpoint',
    'read',
    'confirm',
    'clear',
    'observe',
    'read'
  ]);
});

test('missing or forbidden witness preserves the original failure without reissuing', async () => {
  for (const mode of ['require-response', 'missing', 'stale']) {
    const { claim, control, complete, log } = fixture();
    if (mode === 'require-response') control.acknowledgement = mode;
    claim.confirmInitialPublicationAsync = async () => {
      log.push('prove');
      if (mode === 'stale') throw stale;
      return null;
    };
    await assert.rejects(complete, (error) => error === lost);
    assert.deepEqual(log, mode === 'require-response' ? ['publish'] : ['publish', 'prove']);
  }
});

test('an incomplete native route fails before the first write', async () => {
  for (const key of [
    'publishAsync',
    'confirmInitialPublicationAsync',
    'readAsync',
    'confirmPublicationAsync'
  ]) {
    const { claim, store, complete, log } = fixture();
    delete (key in claim ? claim : store)[key];
    await assert.rejects(complete, { code: 'ASYNC_PUBLICATION_UNAVAILABLE' });
    assert.deepEqual(log, []);
  }
});

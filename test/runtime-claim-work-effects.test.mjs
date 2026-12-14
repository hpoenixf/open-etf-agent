import assert from 'node:assert/strict';
import test from 'node:test';
import { bindClaimWorkEffects } from '../src/runtime/claim-work-effects.mts';

const syncTrap = () => assert.fail('PostgreSQL reached a synchronous claim method');
const asyncTrap = () => assert.fail('local claim reached a PostgreSQL method');
const state = Object.freeze({ phase: 'tool-dispatched', toolsDispatched: 1 });

function fixture(mode) {
  const log = [];
  const read = { fence: 13 };
  const claim = {};
  const ops = {
    read: [[], read],
    reserve: [['tool', state], 'metered'],
    rejectProposalGroup: [[state], 'rejected'],
    dispatchUnmeteredTool: [[state], 'unmetered']
  };
  for (const [name, [input, output]] of Object.entries(ops)) {
    const consume = function (...args) {
      assert.equal(this, claim);
      assert.deepEqual(args, input);
      if (input.includes(state)) assert.equal(args.at(-1), state);
      log.push(name);
      return output;
    };
    claim[name] = mode === 'local' ? consume : syncTrap;
    claim[name + 'Async'] =
      mode === 'postgres'
        ? async function (...args) {
            return consume.call(this, ...args);
          }
        : asyncTrap;
  }
  return { claim, log, read };
}

for (const mode of ['postgres', 'local']) {
  test(
    mode + ' binds the original claim and persists exact metered and free transitions',
    async () => {
      const { claim, log, read } = fixture(mode);
      const effects = bindClaimWorkEffects(claim, mode, true);
      Object.keys(claim).forEach((key) => {
        claim[key] = syncTrap;
      });
      const view = effects.read();
      assert.equal(view instanceof Promise, mode === 'postgres');
      assert.equal(await view, read);
      assert.equal(await effects.persistToolDispatch(state, 'metered'), 'metered');
      assert.equal(await effects.persistToolDispatch(state, 'unmetered'), 'unmetered');
      assert.equal(await effects.rejectToolGroup(state), 'rejected');
      assert.deepEqual(log, ['read', 'reserve', 'dispatchUnmeteredTool', 'rejectProposalGroup']);
    }
  );
}

for (const absent of [
  'readAsync',
  'reserveAsync',
  'rejectProposalGroupAsync',
  'dispatchUnmeteredToolAsync'
]) {
  test('incomplete native work claim fails before any effect: ' + absent, () => {
    const { claim, log } = fixture('postgres');
    delete claim[absent];
    assert.throws(() => bindClaimWorkEffects(claim, 'postgres', true), {
      code: 'ASYNC_CHECKPOINT_UNAVAILABLE'
    });
    assert.deepEqual(log, []);
  });
}

test('native restricted profile can read and debit but cannot fall back for a free tool', async () => {
  const { claim, log } = fixture('postgres');
  delete claim.dispatchUnmeteredToolAsync;
  const effects = bindClaimWorkEffects(claim, 'postgres', false);
  assert.equal(await effects.persistToolDispatch(state, 'metered'), 'metered');
  assert.throws(() => effects.persistToolDispatch(state, 'unmetered'), {
    code: 'ASYNC_CHECKPOINT_UNAVAILABLE'
  });
  assert.deepEqual(log, ['reserve']);
});

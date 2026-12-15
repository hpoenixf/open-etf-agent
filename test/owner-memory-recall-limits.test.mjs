import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { bindOwnerMemoryRecall } from '../src/owner-memory/recall.mts';

const turn = { projectId: 'fixture', conversationId: 'a', messageId: 'b', runId: 'root' };
const reservation = { rootId: 'root', runId: 'root', modelOrdinal: 1 };

function fixture(body = 'synthetic preference') {
  const events = [];
  const rows = [1, 2, 3].map((id) => ({ id, version: 1, sha256: 'fixture', enabled: true, body }));
  const host = {
    authorize: async () => ({
      role: 'owner',
      workspaceId: turn.projectId,
      temporary: false,
      current: () => true
    }),
    store: { recall: async () => rows, revalidate: async () => rows },
    observe: (_turn, status) => events.push(status)
  };
  return { host, events };
}

for (const phase of ['authorize', 'recall', 'revalidate']) {
  test(`late rejection is handled after the ${phase} deadline`, async () => {
    const { host, events } = fixture();
    const pending = Promise.withResolvers();
    const dependency = phase === 'authorize' ? host : host.store;
    dependency[phase] = () => pending.promise;
    const reference = await bindOwnerMemoryRecall(host, {}, turn, 'Question');
    if (phase === 'revalidate') {
      assert.equal(typeof reference, 'function');
      assert.equal(await reference({ reservation, route: {} }), undefined);
    } else {
      assert.equal(reference, undefined);
    }
    pending.reject(new Error('synthetic delayed database rejection'));
    await setImmediate();
    const expected = phase === 'revalidate' ? ['selected', 'unavailable'] : ['unavailable'];
    assert.deepEqual(events, expected);
  });
}

test('oversized escaped memory reports unavailable without injecting text', async () => {
  const { host, events } = fixture('"'.repeat(1000));
  const reference = await bindOwnerMemoryRecall(host, {}, turn, 'Question');
  assert.equal(await reference({ reservation, route: {} }), undefined);
  assert.deepEqual(events, ['selected', 'unavailable']);
});

test('an asynchronous diagnostic failure does not escape the recall path', async () => {
  const { host } = fixture();
  host.observe = async () => {
    throw new Error('synthetic diagnostic failure');
  };
  const reference = await bindOwnerMemoryRecall(host, {}, turn, 'Question');
  assert.ok(await reference({ reservation, route: {} }));
  await setImmediate();
});

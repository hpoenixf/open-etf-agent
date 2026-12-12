import test from 'node:test';
import assert from 'node:assert/strict';
import { createHomeFeed } from '../src/gui/home-recommendations.mjs';
const batches = [
  { batchId: 'am', generatedAt: '2026-01-02T00:00:00Z' },
  { batchId: 'pm', generatedAt: '2026-01-01T12:00:00Z' }
];
const payload = (batchId = 'am', count = 15) => ({
  batches,
  batchId,
  items: Array.from({ length: count }, (_, i) => ({
    id: batchId + i,
    title: '主题 ' + i,
    description: '一个研究问题',
    action: i % 2 ? 'chat' : 'schedule',
    prompt: '研究问题 ' + i
  }))
});
function setup(
  read = async (id) => payload(id ?? 'am'),
  consume = async () => ({ consumed: true })
) {
  const calls = [],
    receipts = [];
  const f = createHomeFeed({
    read: (id) => {
      calls.push(id);
      return read(id);
    },
    consume: (ref) => {
      receipts.push(ref);
      return consume(ref);
    }
  });
  return { f, calls, receipts };
}
test('one read yields all fifteen cards, five local pages wrap, round switching has an independent cache', async () => {
  const { f, calls } = setup();
  await f.show();
  assert.deepEqual(calls, []);
  f.setScope('owner');
  await f.show();
  for (let page = 0; page < 5; page++) {
    const v = f.snapshot();
    assert.equal(v.pages, 5);
    assert.equal(v.page, page);
    assert.equal(v.cards.length, 3);
    assert.equal(v.cards[0].id, 'am' + page * 3);
    f.nextPage();
  }
  assert.equal(f.snapshot().page, 0);
  assert.deepEqual(calls, [null]);
  await f.show('pm');
  assert.equal(f.snapshot().cards[0].id, 'pm0');
  await f.show('am');
  await f.show('pm');
  assert.deepEqual(calls, [null, 'pm']);
});
test('short and empty batches do not pad; failed reads can be retried', async () => {
  let n = 0;
  const { f } = setup(async () => {
    if (++n === 1) throw Error();
    return payload('am', n === 2 ? 0 : 4);
  });
  f.setScope('owner');
  await f.show();
  assert.equal(f.snapshot().status, 'error');
  await f.show();
  assert.equal(f.snapshot().count, 0);
  await f.show();
  f.nextPage();
  assert.equal(f.snapshot().cards.length, 1);
});
test('consumption is a separate idempotent receipt; preview/cancel perform no write and change of scope invalidates outstanding actions', async () => {
  const { f, receipts } = setup();
  f.setScope('one');
  await f.show();
  const ref = f.source('am0');
  assert.ok(ref);
  assert.equal(f.source('am4'), null);
  assert.equal(f.snapshot().count, 15);
  assert.deepEqual(receipts, []);
  const receipt = { kind: 'schedule', watchId: 'fixture' };
  await f.acknowledged(ref, receipt);
  await f.acknowledged(ref, receipt);
  assert.deepEqual(receipts, [{ batchId: 'am', id: 'am0', receipt }]);
  assert.equal(f.snapshot().count, 14);
  const old = f.source('am1');
  f.setScope(null);
  assert.equal(f.snapshot().count, 0);
  await f.acknowledged(old);
  assert.equal(receipts.length, 1);
});
test('a stale fetch cannot repaint a different owner; error consuming does not reoffer the same confirmed action', async () => {
  let resolve;
  const { f } = setup(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
    async () => {
      throw Error();
    }
  );
  f.setScope('one');
  const wait = f.show();
  f.setScope(null);
  resolve(payload());
  await wait;
  assert.equal(f.snapshot().count, 0);
  assert.equal(f.snapshot().status, 'idle');
  f.setScope('two');
  const next = f.show();
  resolve(payload());
  await next;
  assert.equal(
    await f.acknowledged(f.source('am0'), { kind: 'schedule', watchId: 'fixture' }),
    false
  );
  assert.equal(f.snapshot().count, 14);
});

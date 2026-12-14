import test from 'node:test';
import assert from 'node:assert/strict';
import { createOwnerAllocationReader } from '../src/portfolio-ledger/allocation.mts';
const owner = {},
  guest = {},
  time = () => Date.parse('2026-10-21T08:00:00Z');
const target = {
  schemaVersion: 'portfolio-allocation-snapshot@1',
  asOf: '2026-10-20',
  complete: true,
  accountNumber: 'synthetic do not forward',
  buckets: [
    { id: 'growth', actualBps: 4800, targetBps: 5000, rawHolding: 'synthetic sensitive' },
    { id: 'cash', actualBps: 5200, targetBps: 5000 }
  ]
};
const setup = (input = target) => {
  let reads = 0;
  return {
    reader: createOwnerAllocationReader({
      now: time,
      authorize: (context) => (context === owner ? 'owner' : context === guest ? 'guest' : null),
      readSnapshot: () => {
        reads++;
        return input;
      }
    }),
    reads: () => reads
  };
};
test('refuses guest, anonymous and a forged role before source is touched', async () => {
  const x = setup();
  for (const context of [guest, null, { role: 'owner' }])
    assert.deepEqual(await x.reader(context), { status: 'denied' });
  assert.equal(x.reads(), 0);
});
test('calculates signed basis point deltas and strips all unapproved fields', async () => {
  const x = setup();
  const out = await x.reader(owner);
  assert.deepEqual(out, {
    status: 'available',
    asOf: '2026-10-20',
    unit: 'bps',
    buckets: [
      { id: 'growth', actualBps: 4800, targetBps: 5000, deltaBps: -200 },
      { id: 'cash', actualBps: 5200, targetBps: 5000, deltaBps: 200 }
    ]
  });
  assert.equal(x.reads(), 1);
});
test('past dates remain visible but stale or incomplete data never yields target deltas', async () => {
  for (const [input, expected] of [
    [{ ...target, asOf: '2026-10-02' }, 'stale'],
    [{ ...target, buckets: [target.buckets[0]], complete: false }, 'partial'],
    [
      { ...target, buckets: [target.buckets[0], { id: 'cash', actualBps: 5200, targetBps: null }] },
      'available'
    ]
  ]) {
    const out = await setup(input).reader(owner);
    assert.equal(out.status, expected);
    assert.ok(out.buckets.every((row) => !Object.hasOwn(row, 'deltaBps')));
  }
});
test('rejects future snapshots, duplicate buckets, invented totals and non-finite amounts', async () => {
  for (const input of [
    { ...target, asOf: '2026-10-22' },
    { ...target, asOf: '2026-09-31' },
    { ...target, buckets: [target.buckets[0], target.buckets[0]] },
    { ...target, buckets: [target.buckets[1]] },
    { ...target, buckets: [{ ...target.buckets[0], actualBps: Infinity }] }
  ])
    assert.deepEqual(await setup(input).reader(owner), { status: 'unavailable' });
});
test('keeps all four source dates separate and does not turn newly rebuilt historical data current', async () => {
  const sourceDates = {
    holdingsAsOf: '2026-10-20',
    valuationAsOf: '2026-10-09',
    reportGeneratedAt: '2026-10-20T03:00:00+08:00',
    retrievedAt: '2026-10-21T05:00:00Z',
    freshness: 'stale',
    internalSourceId: 'do-not-copy'
  };
  const out = await setup({ ...target, sourceDates }).reader(owner);
  assert.equal(out.status, 'stale');
  const { internalSourceId, ...safeDates } = sourceDates;
  assert.deepEqual(out.sourceDates, safeDates);
  assert.equal(out.buckets[0].actualBps, 4800);
  assert.equal(Object.hasOwn(out.buckets[0], 'deltaBps'), false);
  assert.equal(
    (
      await setup({ ...target, sourceDates: { ...sourceDates, freshness: 'estimated' } }).reader(
        owner
      )
    ).status,
    'estimated'
  );
  assert.deepEqual(
    await setup({ ...target, sourceDates: { ...sourceDates, holdingsAsOf: '2026-10-21' } }).reader(
      owner
    ),
    { status: 'unavailable' }
  );
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, chmod, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import {
  createOwnerPortfolioTool,
  projectFundStatement
} from '../src/portfolio-ledger/statement.mts';

const owner = {},
  live = () => Date.parse('2030-04-10T12:00:00Z');
const fixture = () => ({
  schemaVersion: 'fund-valuation-statement@1',
  asOf: '2030-04-09',
  currency: 'CNY',
  declaredTotalCents: 3,
  holdings: [
    { fundCode: '000001', bucket: 'income', valueCents: 1, navDate: '2030-04-08' },
    { fundCode: '000002', bucket: 'growth', valueCents: 1, navDate: '2030-04-09' },
    { fundCode: '000003', bucket: 'gold', valueCents: 1, navDate: '2030-04-09' }
  ]
});
const tool = (snapshotFile, now = live) =>
  createOwnerPortfolioTool({ snapshotFile, now, authorize: (x) => (x === owner ? 'owner' : null) });
async function local(t) {
  const d = await mkdtemp(join(process.cwd(), '.portfolio-fixture-'));
  t.after(() => rm(d, { recursive: true, force: true }));
  const p = join(d, 'statement.json');
  await writeFile(p, JSON.stringify(fixture()), { mode: 0o600 });
  return { d, p };
}
test('real private file returns only aggregate weights and mixed dates', async (t) => {
  const { p } = await local(t);
  const x = await tool(p)(owner);
  assert.equal(x.status, 'available');
  assert.deepEqual(x.buckets, [
    { id: 'gold', actualBps: 3334 },
    { id: 'growth', actualBps: 3333 },
    { id: 'income', actualBps: 3333 }
  ]);
  assert.equal(
    x.buckets.reduce((n, r) => n + r.actualBps, 0),
    10000
  );
  assert.deepEqual(x.valuation, {
    basis: 'fund-statement-only',
    currency: 'CNY',
    earliestNavDate: '2030-04-08',
    latestNavDate: '2030-04-09',
    mixedNavDates: true
  });
  for (const s of [
    'fundCode',
    '000001',
    'valueCents',
    'declaredTotalCents',
    'targetBps',
    'deltaBps'
  ])
    assert.ok(!JSON.stringify(x).includes(s));
});
test('anonymous, guest and spoofed owner remain denied regardless of path', async (t) => {
  const { d, p } = await local(t);
  for (const file of [p, join(d, 'not-there')])
    for (const identity of [null, {}, { role: 'owner', path: p }])
      assert.deepEqual(await tool(file)(identity), { status: 'denied' });
});
test('owner read fails closed on a symlink or a group/world-readable file', async (t) => {
  const { d, p } = await local(t);
  const link = join(d, 'link');
  await symlink(p, link);
  assert.deepEqual(await tool(link)(owner), { status: 'unavailable' });
  await chmod(p, 0o640);
  assert.deepEqual(await tool(p)(owner), { status: 'unavailable' });
});
test('old snapshot remains historical and does not imply targets', async (t) => {
  const { p } = await local(t);
  const x = await tool(p, () => Date.parse('2030-05-10T12:00:00Z'))(owner);
  assert.equal(x.status, 'stale');
  assert.ok(x.buckets.every((x) => !Object.hasOwn(x, 'deltaBps')));
});
test('rejects totals mismatch, duplicate codes, future NAV, missing cents and unapproved data', () => {
  for (const mutate of [
    (x) => (x.declaredTotalCents = 4),
    (x) => (x.holdings[0].fundCode = '000002'),
    (x) => (x.holdings[0].navDate = '2030-04-10'),
    (x) => (x.holdings[0].valueCents = 1.1),
    (x) => (x.holdings[0].account = 'synthetic'),
    (x) => (x.ownerId = 'synthetic')
  ]) {
    const x = fixture();
    mutate(x);
    assert.throws(() => projectFundStatement(x));
  }
});

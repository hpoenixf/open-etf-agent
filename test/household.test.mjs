import assert from 'node:assert/strict';
import test from 'node:test';
import { facts, monthView } from '../src/household/facts.mts';
import { overview, review } from '../src/household/review.mts';
import { sample } from '../fixtures/household/demo.mjs';
import { readFile } from 'node:fs/promises';

test('household portfolio overview deduplicates exact versions and refuses overlapping totals', async () => {
  const input = facts.parse(sample());
  const jan = JSON.parse(await readFile('fixtures/portfolio-ledger/january.json', 'utf8'));
  input.asOf = jan.asOf;
  const a = { versionId: 'one', input: jan },
    b = { versionId: 'two', input: jan };
  const view = overview(input, [a, a]);
  assert.equal(view.knownSecuritiesCents, 220000);
  assert.equal(view.snapshots.length, 1);
  assert.equal(view.knownPortfolioCashCents, 0);
  assert.equal(overview(input, [a, b]).netCents, null);
  assert.equal(overview(input, []).coverage, 'manual-only');
  jan.accounts[0].positions[1].valueCents = null;
  const partial = overview(input, [a]);
  assert.equal(partial.coverage, 'partial');
  assert.equal(partial.knownSecuritiesCents, 180000);
  assert.equal(partial.netCents, null);
  input.balances[0].id = jan.accounts[0].accountId;
  assert.deepEqual(overview(input, [a]).overlap, ['synthetic-a']);
});

test('split payments match one obligation only, projected income never becomes actual', () => {
  const input = facts.parse(sample());
  const food = input.payments.find((p) => p.id === 'food');
  food.cents = 300000;
  input.payments.push({ ...food, id: 'second', cents: 200000 });
  const view = monthView(input, '2026-03');
  assert.equal(view.differences[1].deltaCents, 0);
  assert.equal(view.expense, 500000);
  assert.equal(view.unmatched.length, 3);
  input.payments[0].planId = 'possible';
  assert.throws(() => facts.parse(input));
});
test('partial coverage never turns missing evidence into a full saving rate or plan deviation', () => {
  const a = facts.parse(sample()),
    b = facts.parse(sample(true));
  b.uncovered = ['未核对的现金账户'];
  assert.equal(monthView(b, '2026-03').savingRate, null);
  assert.equal(review(a, b, ['2026-03'], null).mode, 'incomplete');
  assert.equal(review(a, b, [], null).mode, 'plans-only');
  b.uncovered = [];
  b.asOf = '2026-03-16';
  assert.equal(monthView(b, '2026-03').complete, false);
});

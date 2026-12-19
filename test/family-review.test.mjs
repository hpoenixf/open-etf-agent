import test from 'node:test';
import assert from 'node:assert/strict';
import { entityView, ledger } from '../src/household/entity-view.mts';
import { materials, grant, meeting } from '../src/household/sharing.mts';
import { milestone, reviewMilestone } from '../src/household/milestones.mts';
import { checkRules, rule, plan } from '../src/household/rules.mts';
import * as demo from '../fixtures/family-review/demo.mjs';

test('company cash is attributed once without equity book values or household liquidity', () => {
  const raw = demo.ledger();
  const report = entityView(ledger.parse(raw));
  assert.equal(report.indirectCashCents, 60000000);
  assert.equal(report.householdAvailableCents, 0);
  assert.equal(report.contingent[0].cents, 8000000);
  assert.equal(report.interests[0].carryingCents, 70000000);
  raw.distributions[0].confirmed = true;
  assert.throws(() => entityView(raw));
  raw.distributions[0].receipt = 'receipt-1';
  const paid = entityView(raw);
  assert.equal(paid.householdAvailableCents, 1000000);
  assert.equal(paid.indirectCashCents, 59400000);
  raw.accounts[0].restricted = true;
  assert.throws(() => entityView(raw));
});
test('shared subsidiaries reconcile along every path and invalid graphs withhold attribution', () => {
  const raw = demo.ledger();
  const add = (owner, entity, bps) =>
    raw.interests.push({ owner, entity, bps, carryingCents: 100, document: 'registry' });
  add('family', 'holding', 5000);
  add('holding', 'company', 4000);
  assert.equal(entityView(raw).indirectCashCents, 80000000);
  raw.interests[2].bps++;
  assert.deepEqual(entityView(raw).review, ['over-allocation']);
  assert.equal(entityView(raw).indirectCashCents, null);
  raw.interests[2].bps--;
  add('company', 'holding', 1000);
  assert.deepEqual(entityView(raw).review, ['cycle']);
  raw.interests.pop();
  raw.interests[0].document = null;
  assert.deepEqual(entityView(raw).review, ['missing-document']);
  assert.equal(entityView(raw).indirectCashCents, null);
});
test('summary selection never includes an aggregate, original, role-ineligible topic or attachment', () => {
  const g = grant.parse(demo.grant('a'.repeat(64)));
  assert.deepEqual(g.operations, ['read']);
  assert.deepEqual(materials(g, demo.ledger()), [{ id: 'treasury', cents: 100000000 }]);
  assert.throws(() => grant.parse({ ...g, fields: ['original'] }));
  const m = meeting.parse(demo.meeting());
  const fields = ['topic', 'attachments'];
  const req = { ...g, purpose: 'meeting-review', fields, objects: ['liquidity'] };
  assert.deepEqual(
    materials(req, m)[0].attachments.map((a) => a.id),
    ['public-note']
  );
  assert.deepEqual(
    materials({ ...req, role: 'professional' }, m)[0].attachments.map((a) => a.id),
    ['legal-note']
  );
  assert.throws(() => materials({ ...req, objects: ['private'] }, m));
  assert.equal(
    materials({ ...req, objects: ['private'], role: 'family' }, m)[0].topic,
    '家庭内部安排'
  );
});
test('a goal-only review needs no income or personal record and reassesses weekly effort', () => {
  const { kind, id, goal, from, through } = demo.milestone();
  const first = milestone.parse({ kind, id, goal, from, through });
  assert.equal(reviewMilestone(first).weekly.excess, null);
  const input = demo.milestone();
  const prev = milestone.parse(input);
  input.availableHours = 2;
  input.evidence[1].status = 'verified';
  const review = reviewMilestone(milestone.parse(input), prev);
  assert.deepEqual(review.changes, ['availableHours']);
  assert.equal(review.weekly.excess, 2);
  assert.deepEqual(
    ['verified', 'pending', 'changed', 'disputed'].map((k) => review[k].length),
    [1, 1, 1, 1]
  );
  assert.equal(review.pending[0].status, 'pending');
  assert.throws(() => milestone.parse({ ...input, salary: 50000 }));
});
const version = (value) => ({ version: 'rule-' + value.id, value: rule.parse(value) });
test('the same confirmed account covers 20%, 21%, preference rank and hard conflicts', async () => {
  const snapshot = await demo.snapshot(),
    r = demo.rule();
  const verify = async (bps, rules) =>
    checkRules(plan.parse(await demo.plan(bps)), snapshot, rules.map(version), demo.day);
  const within = await verify(2000, [r]);
  assert.equal(within.decisions[0].status, 'within');
  assert.equal(within.decisions[0].differencePoints, 0);
  const fail = await verify(2100, [r]);
  assert.equal(fail.decisions[0].actualPercent, 21);
  assert.equal(fail.decisions[0].differencePoints, 1);
  assert.equal(fail.decisions[0].status, 'breach');
  assert.equal(fail.evidence.length, 2);
  const preferred = await verify(2100, [{ ...r, strength: 'preference', origin: 'migration' }]);
  assert.equal(preferred.rankingPenalty, 1);
  assert.equal(preferred.needsConfirmation, false);
  assert.throws(() => rule.parse({ ...r, origin: 'migration' }));
  const conflict = await verify(2000, [r, { ...r, id: 'floor', bound: 'minimum', limit: 2500 }]);
  assert.deepEqual(conflict.conflicts, [['rule-floor', 'rule-cap']]);
  assert.deepEqual((await verify(2100, [{ ...r, account: 'synthetic-b' }])).decisions, []);
});
test('missing denominator, unclassified exposure and dated holdings give reasons instead of passing', async () => {
  const snapshot = await demo.snapshot(),
    p = await demo.plan(),
    versions = [version(demo.rule())];
  const decision = (date = demo.day) => checkRules(p, snapshot, versions, date).decisions[0];
  assert.equal(decision('2030-03-03').reason, 'stale');
  p.disclosures[0].exposures[0].industryId = null;
  assert.equal(decision().reason, 'unclassified');
  p.disclosures[0].disclosedOn = '2030-02-01';
  assert.equal(decision().actualPercent, null);
  snapshot.input.accounts[0].declaredTotalCents = null;
  assert.equal(decision().reason, 'missing-denominator');
  assert.equal(decision().status, 'review');
});

test('a stale preference cannot block a plan or become a hard constraint', async () => {
  const result = checkRules(
    await demo.plan(),
    await demo.snapshot(),
    [version({ ...demo.rule(), strength: 'preference' })],
    '2030-03-03'
  );
  assert.equal(result.decisions[0].reason, 'stale');
  assert.equal(result.needsConfirmation, false);
  assert.equal(result.rankingPenalty, 0);
});

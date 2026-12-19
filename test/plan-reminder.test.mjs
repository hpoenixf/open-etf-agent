import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openPlanReminder } from '../src/schedule/plan-reminder.mts';
import { hash } from '../src/schedule-delivery/model.mts';
import { actionReminder } from '../src/actions/reminders.mts';

const at = (minutes) =>
  new Date(Date.parse('2030-06-01T10:00:00Z') + minutes * 60000).toISOString();
const date = { kind: 'date' };
const level = (n, level) => ({ kind: 'level', at: at(n), rule: 'budget', level });
async function setup(t, extra = {}) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'plan-reminder-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const card = {
    eventId: 'test',
    revision: 1,
    purpose: 'review',
    due: at(15),
    channel: 'inbox',
    grantVersion: 'v1',
    transitionRule: 'budget',
    opportunitySource: 'calendar',
    ...extra
  };
  const session = { role: 'owner', ownerId: 'owner', workspaceId: 'workspace' };
  const calls = [];
  let now = 0;
  const host = {
    directory,
    conversationId: 'plan',
    session,
    clock: () => Date.parse(at(now)),
    current: () => card,
    confirmOnce: async (r) => {
      calls.push(r);
      return { runId: 'scheduled' };
    }
  };
  const open = () => openPlanReminder(host);
  const service = open();
  const { id, revision } = await service.propose('test');
  const choice = { id, revision, choice: 'confirm' };
  const store = join(directory, 'plan-inbox-' + hash([session.workspaceId, session.ownerId]));
  return { service, host, store, card, id, choice, open, calls, advance: (n) => (now = n) };
}
test('one selected owner date enters native scheduling once, then native acceptance and owner read stay separate', async (t) => {
  const { service, host, store, id, choice, open, calls, advance } = await setup(t);
  assert.throws(() => openPlanReminder({ ...host, session: { ...host.session, role: 'guest' } }));
  await assert.rejects(service.check(id, date), /NOT_CONFIRMED/);
  await assert.rejects(service.decide({ ...choice, revision: 'stale' }), /STALE/);
  await Promise.all([service.decide(choice), open().decide(choice)]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].schedule.scheduledInstant, at(15));
  assert.equal(calls[0].confirmOnce, true);
  assert.equal(await service.check(id, date), 'not-due');
  advance(15);
  await Promise.all(Array.from({ length: 6 }, () => open().check(id, date)));
  assert.equal(await open().check(id, date), 'replay');
  const [receipt] = await open().history(id);
  assert.equal(receipt.delivery, 'accepted');
  assert.equal(receipt.read, false);
  const { items } = await actionReminder({ store, command: 'list', options: {} });
  assert.equal(items.length, 1);
  assert.equal(items[0].text, '您预约的事项已到期，请在站内核对。');
  await assert.rejects(service.acknowledge(id, 'unknown'), /NOT_FOUND/);
  await service.acknowledge(id, receipt.receiptId);
  assert.equal((await open().history(id))[0].read, true);
});
test('reopening after missing evidence preserves the breach until recovery, independent of a booked date', async (t) => {
  const { service, id, open, choice, advance } = await setup(t);
  await service.decide(choice);
  advance(15);
  const states = [];
  for (const [i, value] of [
    'normal',
    'breach',
    'breach',
    'missing',
    'breach',
    'normal',
    'breach'
  ].entries()) {
    states.push(await open().check(id, level(i, value)));
  }
  assert.deepEqual(states, [
    'normal',
    'accepted',
    'still-outside',
    'no-data',
    'still-outside',
    'recovered',
    'accepted'
  ]);
  assert.equal(await open().check(id, level(2, 'normal')), 'out-of-order');
  assert.equal((await service.history(id)).filter((x) => x.delivery === 'accepted').length, 2);
  assert.equal(await service.check(id, date), 'accepted');
  assert.equal(await open().check(id, level(6, 'breach')), 'replay');
  assert.equal((await open().history(id)).filter((x) => x.delivery === 'accepted').length, 3);
});
test('unverified, expired and repeated source versions are silent, including concurrent checks', async (t) => {
  const { service, id, choice, advance, open } = await setup(t);
  await service.decide(choice);
  advance(5);
  const change = {
    kind: 'window',
    source: 'calendar',
    version: 'v1',
    verified: true,
    at: at(1),
    until: at(6)
  };
  assert.equal(await service.check(id, { ...change, verified: false }), 'unverified-or-expired');
  assert.equal(await service.check(id, { ...change, until: at(5) }), 'unverified-or-expired');
  await Promise.all([service.check(id, change), open().check(id, change)]);
  assert.equal(await open().check(id, { ...change, at: at(2) }), 'replay');
  assert.equal((await service.history(id)).filter((x) => x.delivery === 'accepted').length, 1);
});
test('changing date or grant, cancelling, or withdrawing the event prevents later delivery', async (t) => {
  for (const change of ['due', 'grant', 'cancel', 'remove']) {
    const { service, id, open, choice, card, host, advance } = await setup(t, {
      purpose: 'expense',
      transitionRule: null
    });
    await service.decide(choice);
    advance(15);
    if (change === 'due') card.due = at(16);
    if (change === 'grant') card.grantVersion = 'v2';
    if (change === 'cancel') await service.cancel(id);
    if (change === 'remove') host.current = () => null;
    assert.equal(
      await open().check(id, date),
      change === 'cancel' ? 'cancelled' : 'revoked-or-changed'
    );
  }
});
test('when the inbox cannot be inspected, restart only reconciles the outstanding claim', async (t) => {
  const { service, id, store, choice, open, advance } = await setup(t);
  await service.decide(choice);
  advance(15);
  await writeFile(store, 'synthetic unavailable inbox');
  assert.equal(await service.check(id, date), 'reconcile-first');
  await unlink(store);
  assert.equal(await open().check(id, date), 'reconcile-first');
  assert.equal((await open().history(id))[0].delivery, 'unknown');
  assert.deepEqual((await actionReminder({ store, command: 'list', options: {} })).items, []);
});
test('an acceptance recovered after connection loss is linked without a second dispatch', async (t) => {
  const { service, id, card, store, choice, open, advance } = await setup(t);
  await service.decide(choice);
  advance(15);
  await writeFile(store, 'temporarily offline');
  assert.equal(await service.check(id, date), 'reconcile-first');
  await unlink(store);
  const reference = hash([card, date]);
  const accepted = await actionReminder({
    store,
    command: 'add',
    confirmationRevision: reference,
    options: { reference, due: card.due, text: '您预约的事项已到期，请在站内核对。' }
  });
  assert.equal(await open().check(id, date), 'replay');
  assert.equal((await open().history(id))[0].receiptId, accepted.id);
  assert.equal((await actionReminder({ store, command: 'list', options: {} })).items.length, 1);
});

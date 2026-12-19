import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { createToolPolicyPilot } from '../src/runtime/tool-policy.mts';
import { actionReminder } from '../src/actions/reminders.mts';

const page = (id = 'public', documentId = 'atlas-a') => ({
  id,
  name: 'read_page',
  arguments: { documentId, page: 1 }
});
const read = { id: 'read', name: 'read_portfolio', arguments: { resourceId: 'book' } };
const write = (id, name = 'confirm_portfolio', resourceId = 'book') => ({
  id,
  name,
  arguments: { resourceId, draftId: id, targetVersion: 'v1' }
});
const round = (...calls) => ({ kind: 'calls', calls });
async function setup(t) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'tool-policy-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const effects = [],
    decisions = new Map();
  const host = {
    directory,
    workspaceId: 'work',
    subject: 'alice',
    conversationId: 'demo',
    entry: 'workspace',
    limit: 2,
    allowedTools: [
      'read_page',
      'read_portfolio',
      'confirm_portfolio',
      'confirm_memory_import',
      'confirm_reminder',
      'deliver_report',
      'missing'
    ],
    allowedDocuments: ['atlas-a', 'private'],
    publicDocuments: ['atlas-a', 'unselected'],
    grant: () => ({ targetVersion: 'v1', grantVersion: 'g1' }),
    decision: (card) => decisions.get(card.parameters.draftId),
    readPortfolio: async () => effects.length,
    commit: async (card) => {
      effects.push(card.tool);
      return { receiptId: 'ok' };
    }
  };
  const pilot = createToolPolicyPilot(host);
  async function approve(call, ttl) {
    const { id, revision } = await pilot.preview('approval-' + call.id, call, ttl);
    decisions.set(call.id, { id, revision, choice: 'confirm' });
  }
  return { pilot, host, approve, effects };
}
test('each entry checks the actual public fixture and refuses direct, unknown, forged and personal calls', async (t) => {
  const { host, approve, effects } = await setup(t);
  const chosen = write('saved');
  await approve(chosen);
  for (const entry of ['guest', 'trial', 'schedule', 'eval', 'workspace']) {
    const p = createToolPolicyPilot({ ...host, entry });
    assert.deepEqual(
      p.menu().map((x) => x.name),
      entry === 'workspace' ? host.allowedTools.slice(0, 5) : ['read_page']
    );
    const [source, privateRead, commit, ...denied] = await p.execute(
      round(
        page(),
        read,
        chosen,
        page('bad', 'private'),
        page('absent', 'unselected'),
        { ...page('unknown'), name: 'missing' },
        { ...write('forged'), choice: 'confirm' },
        write('mail', 'deliver_report')
      )
    );
    assert.match(source.value.text, /SYNTHETIC/);
    assert.equal(privateRead.status, entry === 'workspace' ? 'ok' : 'denied');
    assert.equal(commit.status, entry === 'workspace' ? 'executed' : 'denied');
    assert.ok(denied.every((x) => x.status === 'denied'));
  }
  assert.deepEqual(effects, ['confirm_portfolio']);
  assert.deepEqual(createToolPolicyPilot({ ...host, allowedTools: [] }).menu(), []);
});
test('controlled public reads overlap up to the cap, complete out of order and return to their IDs', async (t) => {
  const { host } = await setup(t);
  const waits = Array.from({ length: 3 }, () => Promise.withResolvers());
  const starts = waits.map(() => Promise.withResolvers());
  let active = 0,
    peak = 0;
  const p = createToolPolicyPilot({
    ...host,
    readPublic: async ({ page }) => {
      peak = Math.max(peak, ++active);
      starts[page - 1].resolve();
      await waits[page - 1].promise;
      active--;
      return page;
    }
  });
  const result = p.execute(
    round(
      ...waits.map((_, i) => ({
        id: 'call' + i,
        name: 'read_page',
        arguments: { documentId: 'atlas-a', page: i + 1 }
      }))
    )
  );
  await Promise.all([starts[0].promise, starts[1].promise]);
  assert.equal(active, 2);
  waits[1].resolve();
  await starts[2].promise;
  waits[2].resolve();
  waits[0].resolve();
  assert.deepEqual(
    (await result).map((r) => [r.callId, r.value]),
    [
      ['call0', 1],
      ['call1', 2],
      ['call2', 3]
    ]
  );
  assert.equal(peak, 2);
  await assert.rejects(p.execute(round(page(), page())), /DENIED/);
});
test('same-resource commits and a following read remain ordered even across overlapping turns', async (t) => {
  const { host, approve } = await setup(t);
  const a = write('first'),
    b = write('second');
  await approve(a);
  await approve(b);
  const start = Promise.withResolvers(),
    finish = Promise.withResolvers(),
    events = [];
  const p = createToolPolicyPilot({
    ...host,
    commit: async (card) => {
      const id = card.parameters.draftId;
      events.push(id);
      if (id === 'first') {
        start.resolve();
        await finish.promise;
      }
      events.push('done-' + id);
      return { receiptId: id };
    },
    readPortfolio: async () => events.push('read')
  });
  const first = p.execute(round(a, b));
  const last = p.execute(round(read));
  await start.promise;
  assert.deepEqual(events, ['first']);
  finish.resolve();
  await Promise.all([first, last]);
  assert.deepEqual(events, ['first', 'done-first', 'second', 'done-second', 'read']);
});
test('approval binds subject, workspace, tool, arguments, target, current grant and strict expiry', async (t) => {
  const { host, approve, effects, pilot } = await setup(t);
  const a = write('a');
  assert.equal((await pilot.execute(round(a)))[0].status, 'denied');
  await approve(a);
  for (const altered of [
    { subject: 'bob' },
    { workspaceId: 'other' },
    { grant: () => null },
    { grant: () => ({ targetVersion: 'v2', grantVersion: 'g1' }) },
    { grant: () => ({ targetVersion: 'v1', grantVersion: 'revoked' }) }
  ]) {
    const [out] = await createToolPolicyPilot({ ...host, ...altered }).execute(round(a));
    assert.equal(out.status, 'denied');
  }
  for (const altered of [
    write('a', 'confirm_memory_import'),
    write('a', 'confirm_portfolio', 'changed'),
    { ...a, arguments: { ...a.arguments, targetVersion: 'v2' } }
  ]) {
    assert.equal((await pilot.execute(round(altered)))[0].status, 'denied');
  }
  const late = createToolPolicyPilot({ ...host, clock: () => Date.now() + 1000000 });
  assert.equal((await late.execute(round(a)))[0].status, 'expired');
  assert.deepEqual(effects, []);
});
test('a timed-out write remains reserved until settlement, then replays its receipt without another commit', async (t) => {
  const { host, approve } = await setup(t);
  const call = write('slow', 'confirm_memory_import');
  await approve(call);
  const started = Promise.withResolvers(),
    finish = Promise.withResolvers();
  let writes = 0;
  const p = createToolPolicyPilot({
    ...host,
    deadlineMs: 250,
    commit: async () => {
      writes++;
      started.resolve();
      await finish.promise;
      return { receiptId: 'memory' };
    }
  });
  const run = p.execute(round(call));
  await started.promise;
  assert.equal((await run)[0].status, 'execution-unconfirmed');
  finish.resolve();
  assert.equal((await p.execute(round(call)))[0].status, 'executed');
  assert.equal(writes, 1);
});
test('the inbox pilot persists a real native receipt, including concurrent retries from separate hosts', async (t) => {
  const { host, approve } = await setup(t);
  const call = write('appointment', 'confirm_reminder', 'plan');
  await approve(call);
  const store = join(host.directory, 'native-inbox');
  let writes = 0;
  host.commit = async (card, { operationId }) => {
    writes++;
    const receipt = await actionReminder({
      store,
      command: 'add',
      confirmationRevision: operationId,
      options: { text: 'Synthetic appointment', due: '2030-01-01T00:00:00.000Z' }
    });
    return { receiptId: receipt.id };
  };
  const run = () => createToolPolicyPilot(host).execute(round(call));
  await Promise.all([run(), run()]);
  const [replay] = await run();
  const { items } = await actionReminder({ store, command: 'list', options: {} });
  assert.equal(writes, 1);
  assert.equal(items.length, 1);
  assert.equal(replay.value.receiptId, items[0].id);
});

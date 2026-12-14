import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createActionConfirmations } from '../src/actions/confirmation.mts';

async function fixture(t) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'action-confirm-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let time = 1000;
  let executions = 0;
  const adapter = {
    id: 'synthetic-action@1',
    preview: (input) => ({ summary: input.summary }),
    execute: (draft) => ({ summary: draft.card.summary, ordinal: ++executions })
  };
  const open = (overrides = {}) =>
    createActionConfirmations({
      directory,
      workspaceId: 'workspace-a',
      conversationId: 'conversation-a',
      adapter,
      clock: () => time,
      ...overrides
    });
  const input = { id: 'message-1', intent: { summary: 'Synthetic review' }, ttlMs: 500 };
  return {
    adapter,
    open,
    input,
    advance: (ms) => {
      time += ms;
    },
    count: () => executions
  };
}

test('binds an immutable preview, a scope and a deadline before any executable decision', async (t) => {
  const f = await fixture(t);
  const draft = await f.open().propose(f.input);
  assert.equal(draft.state, 'draft');
  assert.equal(f.count(), 0);
  f.advance(100);
  assert.deepEqual(await f.open().propose(f.input), draft);
  await assert.rejects(f.open().propose({ ...f.input, intent: { summary: 'Different' } }), {
    code: 'ACTION_DRAFT_CONFLICT'
  });
  await assert.rejects(f.open().decide({ id: draft.id, revision: 'old', choice: 'confirm' }), {
    code: 'ACTION_STALE_REVISION'
  });
  await assert.rejects(
    f.open().decide({ id: draft.id, revision: draft.revision, choice: 'confirm', card: {} }),
    { code: 'ACTION_EXPLICIT_DECISION_REQUIRED' }
  );
  for (const scope of [{ workspaceId: 'workspace-b' }, { conversationId: 'conversation-b' }]) {
    await assert.rejects(f.open(scope).inspect(draft.id), { code: 'ACTION_DRAFT_NOT_FOUND' });
  }
  const cancelled = await f
    .open()
    .decide({ id: draft.id, revision: draft.revision, choice: 'cancel' });
  assert.equal(cancelled.state, 'cancelled');
  assert.deepEqual(
    await f.open().decide({ id: draft.id, revision: draft.revision, choice: 'confirm' }),
    cancelled
  );
  assert.deepEqual(await f.open().inspect(draft.id), cancelled);
  assert.equal(f.count(), 0);
});

test('expiration is inclusive, durable and cannot dispatch', async (t) => {
  const f = await fixture(t);
  const d = await f.open().propose(f.input);
  f.advance(500);
  const answer = await f.open().decide({ id: d.id, revision: d.revision, choice: 'confirm' });
  assert.equal(answer.state, 'expired');
  f.advance(-10);
  assert.deepEqual(await f.open().inspect(d.id), answer);
  assert.equal(f.count(), 0);
});

test('concurrent confirmations share one native effect and a stable result', async (t) => {
  const f = await fixture(t);
  const d = await f.open().propose(f.input);
  const confirmation = { id: d.id, revision: d.revision, choice: 'confirm' };
  const values = await Promise.all(Array.from({ length: 12 }, () => f.open().decide(confirmation)));
  assert.equal(f.count(), 1);
  const answer = await f.open().inspect(d.id);
  assert.equal(answer.state, 'executed');
  assert.deepEqual(answer.result, { ordinal: 1, summary: 'Synthetic review' });
  assert.ok(values.every((v) => ['executed', 'execution-unconfirmed'].includes(v.state)));
  assert.deepEqual(await f.open().decide(confirmation), answer);
});

test('survives a lost executor reply by reading its native receipt without re-execution', async (t) => {
  const f = await fixture(t);
  let receipts = new Map();
  let calls = 0;
  f.adapter.execute = (draft) => {
    calls++;
    receipts.set(draft.revision, {
      revision: draft.revision,
      result: { nativeId: 'synthetic-result' }
    });
    throw new Error('simulated interrupted response');
  };
  const d = await f.open().propose(f.input);
  const confirmation = { id: d.id, revision: d.revision, choice: 'confirm' };
  assert.equal((await f.open().decide(confirmation)).state, 'execution-unconfirmed');
  assert.equal((await f.open().decide(confirmation)).state, 'execution-unconfirmed');
  f.adapter.lookup = (draft) => receipts.get(draft.revision);
  const recovered = await f.open().inspect(d.id);
  assert.deepEqual(recovered.result, { nativeId: 'synthetic-result' });
  assert.equal(recovered.state, 'executed');
  receipts = new Map();
  assert.deepEqual(await f.open().inspect(d.id), recovered);
  assert.equal(calls, 1);
});

test('refuses a recovery receipt from another decision', async (t) => {
  const f = await fixture(t);
  f.adapter.execute = () => {
    throw new Error('no reply');
  };
  const d = await f.open().propose(f.input);
  await f.open().decide({ id: d.id, revision: d.revision, choice: 'confirm' });
  f.adapter.lookup = () => ({ revision: 'other-revision', result: { nativeId: 'elsewhere' } });
  await assert.rejects(f.open().inspect(d.id), { code: 'ACTION_EXECUTION_RECEIPT_MISMATCH' });
});

test('an incomplete host configuration cannot claim a decision', async (t) => {
  const f = await fixture(t);
  assert.throws(() => f.open({ adapter: { id: f.adapter.id, preview: f.adapter.preview } }), {
    code: 'ACTION_ADAPTER_INVALID'
  });
  assert.throws(() => f.open({ adapter: { ...f.adapter, lookup: true } }), {
    code: 'ACTION_ADAPTER_INVALID'
  });
  const d = await f.open().propose(f.input);
  assert.equal(d.state, 'draft');
  assert.equal(f.count(), 0);
});

test('a temporarily unavailable native read leaves the journal readable and never retries the write', async (t) => {
  const f = await fixture(t);
  let calls = 0;
  f.adapter.execute = () => {
    calls++;
    throw new Error('interrupted reply');
  };
  f.adapter.lookup = () => {
    throw new Error('temporarily offline');
  };
  const d = await f.open().propose(f.input);
  const decision = { id: d.id, revision: d.revision, choice: 'confirm' };
  const unresolved = await f.open().decide(decision);
  assert.equal(unresolved.recovery, 'native-read-unavailable');
  assert.equal(unresolved.state, 'execution-unconfirmed');
  assert.deepEqual(await f.open().inspect(d.id), unresolved);
  f.adapter.lookup = (draft) => ({
    revision: draft.revision,
    result: { nativeId: 'confirmed-later' }
  });
  assert.equal((await f.open().decide(decision)).state, 'executed');
  assert.equal(calls, 1);
});

test('competing confirm and cancel preserve whichever decision won', async (t) => {
  const f = await fixture(t);
  const d = await f.open().propose(f.input);
  const common = { id: d.id, revision: d.revision };
  const decisions = Array.from({ length: 10 }, (_, i) =>
    f.open().decide({ ...common, choice: i % 2 ? 'confirm' : 'cancel' })
  );
  await Promise.all(decisions);
  const result = await f.open().inspect(d.id);
  assert.ok(['executed', 'cancelled'].includes(result.state));
  assert.equal(f.count(), result.state === 'executed' ? 1 : 0);
  assert.deepEqual(await f.open().decide({ ...common, choice: 'cancel' }), result);
  assert.deepEqual(await f.open().decide({ ...common, choice: 'confirm' }), result);
});

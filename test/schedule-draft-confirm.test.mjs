import test from 'node:test';
import assert from 'node:assert/strict';
import { createOnceScheduleConfirmer } from '../src/schedule-draft-confirm.mjs';
import { previewScheduleDraft } from '../src/schedule-draft.mjs';

function fixture(patch = {}) {
  const session = { role: 'owner', workspaceId: 'owner-ws' };
  const confirmation = {
    confirm: true,
    conversationId: 'conversation-1',
    draftId: 'draft-1',
    revision: 2
  };
  const input = { session, confirmation };
  const scope = { workspaceId: 'owner-ws', conversationId: 'conversation-1', draftId: 'draft-1' };
  const draft = {
    ...scope,
    revision: 2,
    ...previewScheduleDraft(
      { question: 'Synthetic question', timing: { kind: 'relative', unit: 'minute', amount: 30 } },
      { timeZone: 'Asia/Shanghai', nowMs: Date.parse('2026-11-30T00:00:00Z') }
    ),
    ...patch
  };
  let reads = 0;
  const calls = [];
  const confirm = createOnceScheduleConfirmer({
    maxLatenessMs: 60_000,
    readDraft: async (key) => {
      assert.deepEqual(key, scope);
      reads++;
      return draft;
    },
    confirmOnce: async (value) => {
      calls.push(value);
      return { status: 'confirmed' };
    }
  });
  return { confirm, input, calls, reads: () => reads };
}

test('guest and non-confirmation never read or write', async () => {
  const f = fixture();
  await assert.rejects(
    f.confirm({ ...f.input, session: { role: 'guest', workspaceId: 'owner-ws' } }),
    { code: 'SCHEDULE_CONFIRM_NOT_FOUND' }
  );
  await assert.rejects(
    f.confirm({ ...f.input, confirmation: { ...f.input.confirmation, confirm: false } }),
    { code: 'SCHEDULE_EXPLICIT_CONFIRMATION_REQUIRED' }
  );
  await assert.rejects(
    f.confirm({ ...f.input, confirmation: { ...f.input.confirmation, question: 'fake' } }),
    { code: 'SCHEDULE_EXPLICIT_CONFIRMATION_REQUIRED' }
  );
  assert.equal(f.reads(), 0);
  assert.deepEqual(f.calls, []);
});

test('cross-conversation lookup and a stale edited revision fail closed', async () => {
  const a = fixture({ conversationId: 'conversation-2' });
  await assert.rejects(a.confirm(a.input), { code: 'SCHEDULE_CONFIRM_NOT_FOUND' });
  const b = fixture({ revision: 3 });
  await assert.rejects(b.confirm(b.input), { code: 'SCHEDULE_CONFIRM_STALE_DRAFT' });
  assert.deepEqual([...a.calls, ...b.calls], []);
});

test('native confirmation receives the same scoped occurrence on retry, with the frozen time', async () => {
  const f = fixture();
  assert.deepEqual(await f.confirm(f.input), { status: 'confirmed' });
  assert.deepEqual(await f.confirm(f.input), { status: 'confirmed' });
  assert.deepEqual(f.calls[0], f.calls[1]);
  assert.match(f.calls[0].schedule.scheduleId, /^draft-[a-f0-9]{64}$/);
  assert.equal(f.calls[0].schedule.scheduledInstant, '2026-11-30T00:30:00.000Z');
  assert.equal(f.calls[0].schedule.definitionRevision, 2);
  assert.equal(f.calls[0].question, 'Synthetic question');
  assert.equal(f.calls[0].confirmOnce, true);
});

test('does not turn repetition or email intent into one-time confirmation', async () => {
  for (const patch of [{ kind: 'daily-watch' }, { emailEnabled: true }]) {
    const f = fixture(patch);
    await assert.rejects(f.confirm(f.input), { code: 'SCHEDULE_CONFIRM_UNSUPPORTED_DRAFT' });
    assert.deepEqual(f.calls, []);
  }
});

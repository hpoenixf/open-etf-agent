import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { openOnceScheduleActions } from '../src/actions/schedule-confirmation.mts';
import { previewScheduleDraft } from '../src/schedule/draft.mts';
import { createOnceScheduleConfirmer } from '../src/schedule/draft-confirm.mts';

test('confirmation freezes the relative preview, requires an owner and calls the native port only once', async (t) => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'once-action-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let now = Date.parse('2030-02-03T01:00:00.000Z');
  const calls = [];
  const host = {
    directory,
    conversationId: 'sample',
    session: { role: 'owner', workspaceId: 'local' },
    timeZone: 'Asia/Shanghai',
    maxLatenessMs: 60000,
    clock: () => now,
    previewScheduleDraft,
    createOnceScheduleConfirmer,
    async confirmOnce(request) {
      calls.push(request);
      return { runId: 'synthetic' };
    }
  };
  assert.throws(
    () => openOnceScheduleActions({ ...host, session: { ...host.session, role: 'guest' } }),
    { code: 'SCHEDULE_CONFIRM_NOT_FOUND' }
  );
  const actions = openOnceScheduleActions(host);
  const intent = {
    question: 'Read the example',
    timing: { kind: 'relative', unit: 'hour', amount: 1 }
  };
  const draft = await actions.propose({ id: 'event', intent });
  now += 30000;
  const reopened = openOnceScheduleActions({ ...host, maxLatenessMs: 120000 });
  const retry = await reopened.propose({ id: 'event', intent });
  assert.deepEqual(retry, draft);
  assert.equal(calls.length, 0);
  const choice = { id: 'event', revision: draft.revision, choice: 'confirm' };
  await assert.rejects(() => reopened.decide({ ...choice, revision: 'wrong' }), {
    code: 'ACTION_STALE_REVISION'
  });
  assert.equal(calls.length, 0);
  const first = await reopened.decide(choice);
  assert.equal(first.state, 'executed');
  assert.deepEqual(await actions.decide(choice), first);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].schedule.scheduledInstant, '2030-02-03T02:00:00.000Z');
  assert.equal(calls[0].schedule.maxLatenessMs, 60000);
  assert.equal(calls[0].workspaceId, 'local');
  assert.equal(calls[0].confirmOnce, true);
  await assert.rejects(
    () =>
      actions.propose({
        id: 'daily',
        intent: { ...intent, timing: { kind: 'daily', localTime: '09:35' } }
      }),
    { code: 'SCHEDULE_CONFIRM_UNSUPPORTED_DRAFT' }
  );
  assert.equal(calls.length, 1);
});

import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { previewScheduleDraft } from '../src/schedule-draft.mjs';

const context = { nowMs: Date.parse('2026-12-01T15:55:00Z'), timeZone: 'Asia/Shanghai' };
const preview = (timing, options = context) =>
  previewScheduleDraft({ question: ' Synthetic task ', timing }, options);
test('relative draft freezes the exact displayed instant, across local midnight', () => {
  assert.deepEqual(preview({ kind: 'relative', amount: 10, unit: 'minute' }), {
    kind: 'once',
    state: 'draft',
    question: 'Synthetic task',
    timeZone: 'Asia/Shanghai',
    scheduledAt: '2026-12-01T16:05:00.000Z',
    emailEnabled: false
  });
  assert.equal(
    preview({ kind: 'relative', amount: 2, unit: 'hour' }).scheduledAt,
    '2026-12-01T17:55:00.000Z'
  );
});
test('daily preview uses the timezone supported by existing Watch', () => {
  assert.deepEqual(preview({ kind: 'daily', localTime: '09:00' }), {
    kind: 'daily-watch',
    state: 'draft',
    question: 'Synthetic task',
    timeZone: 'Asia/Shanghai',
    localTime: '09:00',
    emailEnabled: false
  });
  assert.throws(
    () => preview({ kind: 'daily', localTime: '09:00' }, { ...context, timeZone: 'UTC' }),
    { code: 'SCHEDULE_DRAFT_WATCH_ZONE_UNSUPPORTED' }
  );
});
test('refuses invalid duration and unsupported recurrence instead of guessing', () => {
  for (const amount of [0, -1, 1.5, 721])
    assert.throws(() => preview({ kind: 'relative', amount, unit: 'hour' }), {
      code: 'SCHEDULE_DRAFT_DELAY'
    });
  assert.throws(() => preview({ kind: 'relative', amount: 1, unit: 'toString' }), {
    code: 'SCHEDULE_DRAFT_DELAY'
  });
  assert.throws(() => preview({ kind: 'daily', localTime: '24:00' }), {
    code: 'SCHEDULE_DRAFT_LOCAL_TIME'
  });
  assert.throws(() => preview({ kind: 'weekly', localTime: '09:00' }), {
    code: 'SCHEDULE_DRAFT_TIMING_UNSUPPORTED'
  });
});
test('does not let model intent set approval, delivery recipient, or frozen instant', () => {
  for (const extra of [
    { confirmed: true },
    { emailEnabled: true },
    { recipient: 'fixture@example.test' }
  ])
    assert.throws(
      () =>
        previewScheduleDraft(
          { question: 'synthetic', timing: { kind: 'daily', localTime: '09:00' }, ...extra },
          context
        ),
      { code: 'SCHEDULE_DRAFT_INVALID' }
    );
  assert.throws(
    () =>
      preview({
        kind: 'relative',
        amount: 10,
        unit: 'minute',
        scheduledAt: '2026-12-10T00:00:00Z'
      }),
    { code: 'SCHEDULE_DRAFT_DELAY' }
  );
});

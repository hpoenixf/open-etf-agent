import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { scheduleManagementView } from '../src/schedule-management-view.mjs';

const once = (id, state) => ({
  definition: {
    runId: id,
    question: 'private prompt',
    authorization: { dataApproved: true },
    schedule: { timeZone: 'UTC', scheduledInstant: '2026-12-01T03:00:00Z' }
  },
  schedule: { state },
  run: { id: 'raw-run' }
});
const watch = (id, fields = {}) => ({
  id,
  localTime: '09:00',
  timeZone: 'Asia/Shanghai',
  enabled: true,
  history: [],
  ...fields
});
const view = (items = [], daily) => scheduleManagementView({ once: { items }, watch: daily });

test('combines native once, daily watch and configured email digest without conflating IDs', () => {
  const out = view([once('same', 'confirmed')], {
    autorun: true,
    timeZone: 'Asia/Shanghai',
    items: [watch('same')],
    digest: {
      available: true,
      enabled: true,
      localTime: '20:00',
      history: [{ date: '2026-11-30', status: 'accepted', id: 'raw-id' }]
    }
  });
  assert.equal(out.schemaVersion, 'schedule-management-view@1');
  assert.deepEqual(
    out.items.map(({ kind, id, state }) => [kind, id, state]),
    [
      ['once', 'same', 'confirmed'],
      ['daily-watch', 'same', 'enabled'],
      ['daily-digest', 'daily-digest', 'enabled']
    ]
  );
  assert.deepEqual(out.items[2].latest, { date: '2026-11-30', state: 'accepted' });
  assert.equal(out.items[0].scheduledAt, '2026-12-01T03:00:00Z');
});

test('native confirmed once only offers cancel, never edits or recreates a materialized run', () => {
  assert.deepEqual(
    view(['confirmed', 'materialized', 'missed', 'cancelled'].map((x) => once(x, x))).items.map(
      (x) => x.capabilities
    ),
    [{ cancel: true }, { cancel: false }, { cancel: false }, { cancel: false }]
  );
});

test('keeps disabled, autorun off, and pending confirmation distinct', () => {
  const out = view([], {
    autorun: false,
    items: [
      watch('a', { enabled: false }),
      watch('b', { requiresReview: true }),
      watch('c', { emailEnabled: true }),
      watch('d', { digestEnabled: true, digestConfirmed: true })
    ]
  });
  assert.deepEqual(
    out.items.map((x) => [x.state, x.email]),
    [
      ['paused', 'off'],
      ['needs-review', 'off'],
      ['autorun-off', 'needs-confirmation'],
      ['autorun-off', 'in-digest']
    ]
  );
});

test('does not invent a digest job when none has been configured', () => {
  assert.deepEqual(
    view([], { items: [], digest: { available: true, localTime: null, enabled: false } }).items,
    []
  );
  assert.deepEqual(view().items, []);
});

test('does not copy question, auth, recipient, raw run, or history payload into the list', () => {
  const out = view([once('x', 'confirmed')], {
    autorun: true,
    items: [
      watch('w', {
        question: 'private question',
        history: [{ date: '2026-11-30', status: 'unknown', baseline: 'private baseline' }]
      })
    ],
    digest: {
      enabled: true,
      available: true,
      localTime: '20:00',
      consentToken: 'secret token',
      recipientPreview: 'test@example.com'
    }
  });
  assert.doesNotMatch(
    JSON.stringify(out),
    /private|raw-run|secret token|example\.com|authorization/
  );
  assert.deepEqual(out.items[1].latest, { date: '2026-11-30', state: 'unknown' });
});

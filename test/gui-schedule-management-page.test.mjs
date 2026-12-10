import assert from 'node:assert/strict';
import test from 'node:test';
import { scheduleRows } from '../src/gui/schedule-management-page.mjs';

test('management has readable status, schedule and last execution for different task kinds', () => {
  const rows = scheduleRows({
    schemaVersion: 'schedule-management-view@1',
    items: [
      {
        kind: 'daily-watch',
        id: 'watch-1',
        title: '复核基金日报',
        state: 'enabled',
        localTime: '08:00',
        timeZone: 'Asia/Shanghai',
        latest: { date: '2026-12-10', state: 'completed' },
        capabilities: { edit: true }
      },
      { kind: 'daily-digest', id: 'digest', state: 'needs-review' }
    ]
  });
  assert.equal(rows[0].title, '复核基金日报');
  assert.equal(rows[0].stateLabel, '运行中');
  assert.equal(rows[0].when, '08:00 · Asia/Shanghai');
  assert.equal(rows[0].lastRun, '2026-12-10 · 已完成');
  assert.equal(rows[0].capabilities.edit, true);
  assert.equal(rows[1].title, '邮件摘要');
  assert.equal(rows[1].lastRun, '还没有执行记录');
});

test('unavailable data cannot look like an authoritative empty list', () => {
  assert.throws(() => scheduleRows({ error: 'SCHEDULE_MANAGEMENT_UNAVAILABLE' }));
  assert.throws(() => scheduleRows({ schemaVersion: 'schedule-management-view@1' }));
  assert.deepEqual(scheduleRows({ schemaVersion: 'schedule-management-view@1', items: [] }), []);
});

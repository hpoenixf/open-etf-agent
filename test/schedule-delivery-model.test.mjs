import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeDefinition,
  normalizeTiming,
  after,
  occurrenceIdentity,
  hash,
  verifiedReport
} from '../src/schedule-delivery/model.mjs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
const now = Date.UTC(2026, 11, 2, 0);
test('relative timing reuses frozen owner preview; daily briefings use 09:00 and 20:00 Shanghai', () => {
  const first = normalizeDefinition(
    { question: 'Synthetic', timing: { kind: 'relative', amount: 10, unit: 'minute' } },
    { now, timeZone: 'Asia/Shanghai' }
  );
  assert.equal(first.timing.firstAt, now + 600_000);
  const morning = normalizeDefinition(
    { question: 'Synthetic', briefing: 'morning' },
    { now, timeZone: 'Asia/Shanghai' }
  );
  const evening = normalizeDefinition(
    { question: 'Synthetic', briefing: 'evening' },
    { now, timeZone: 'Asia/Shanghai' }
  );
  assert.equal(new Date(morning.timing.firstAt).toISOString(), '2026-12-02T01:00:00.000Z');
  assert.equal(new Date(evening.timing.firstAt).toISOString(), '2026-12-02T12:00:00.000Z');
  assert.equal(after(morning.timing, morning.timing.firstAt), morning.timing.firstAt + 86_400_000);
  assert.equal(first.email.enabled, false);
});
test('invalid clocks, unsupported daily DST zone, unverified email and missing timestamps fail before writes', () => {
  assert.throws(
    () => normalizeTiming({ kind: 'once', at: '2026-12-02T09:00:00' }, { now, timeZone: 'UTC' }),
    { code: 'SCHEDULE_DELIVERY_INSTANT' }
  );
  assert.throws(
    () =>
      normalizeTiming({ kind: 'daily', localTime: '09:00' }, { now, timeZone: 'America/New_York' }),
    { code: 'SCHEDULE_DELIVERY_DAILY_ZONE_UNSUPPORTED' }
  );
  assert.throws(
    () => normalizeTiming({ kind: 'interval', everyMinutes: 0 }, { now, timeZone: 'UTC' }),
    { code: 'SCHEDULE_DELIVERY_INTERVAL' }
  );
  assert.throws(
    () =>
      normalizeDefinition(
        {
          question: 'Synthetic',
          timing: { kind: 'relative', amount: 1, unit: 'minute' },
          emailEnabled: true
        },
        { now, timeZone: 'UTC' }
      ),
    { code: 'SCHEDULE_DELIVERY_DESTINATION_UNAVAILABLE' }
  );
});
test('occurrence identity includes workspace, revision and original slot; full report is byte verified', () => {
  const def = normalizeDefinition(
    { question: 'Synthetic', timing: { kind: 'relative', amount: 1, unit: 'minute' } },
    { now, timeZone: 'UTC' }
  );
  const task = { workspaceId: 'w', taskId: 't', revision: 1, definition: def };
  const a = occurrenceIdentity(task, def.timing.firstAt);
  assert.equal(a.runId.length, 64);
  assert.equal(occurrenceIdentity(task, def.timing.firstAt).runId, a.runId);
  assert.notEqual(occurrenceIdentity({ ...task, revision: 2 }, def.timing.firstAt).runId, a.runId);
  assert.notEqual(
    occurrenceIdentity({ ...task, workspaceId: 'x' }, def.timing.firstAt).runId,
    a.runId
  );
  const report = {
    runId: a.runId,
    revisionId: 'r1',
    text: '原文\n完整报告\n',
    sha256: hash('原文\n完整报告\n')
  };
  assert.deepEqual(verifiedReport(report, a.runId), report);
  assert.throws(() => verifiedReport({ ...report, text: report.text.trim() }, a.runId), {
    code: 'SCHEDULE_DELIVERY_REPORT_INVALID'
  });
});
test('CLI help and malformed input run as a fresh process and never disclose a connection string', () => {
  const entry = resolve('src/schedule-delivery/cli.mjs');
  const help = spawnSync(process.execPath, [entry, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Unknown attempts/);
  const invalid = spawnSync(
    process.execPath,
    [entry, 'tick', '--workspace', 'owner', '--journal', 'x', '--limit', 'NaN'],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        SCHEDULE_DELIVERY_DATABASE_URL: 'postgres://secret:private-password@example.invalid/prod'
      }
    }
  );
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /SCHEDULE_DELIVERY_LIMIT/);
  assert.doesNotMatch(invalid.stderr, /private-password/);
});

test('ambiguous timing fields and invalid trusted clocks are rejected rather than ignored', () => {
  assert.throws(
    () =>
      normalizeTiming(
        { kind: 'once', at: '2027-01-01T00:00:00Z', everyMinutes: 1 },
        { now, timeZone: 'UTC' }
      ),
    { code: 'SCHEDULE_DELIVERY_TIMING' }
  );
  assert.throws(
    () => normalizeTiming({ kind: 'daily', localTime: '09:00' }, { now: NaN, timeZone: 'UTC' }),
    { code: 'SCHEDULE_DELIVERY_CLOCK' }
  );
});

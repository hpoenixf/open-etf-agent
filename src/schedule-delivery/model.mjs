import { createHash } from 'node:crypto';
import { scheduleCanonical, scheduleRunId } from '../schedule.mjs';
import { previewScheduleDraft } from '../schedule-draft.mjs';
import { ownerScheduleReportSource } from './conversation-source.mjs';

export const PROFILE = 'scheduled-delivery@1';
export const fail = (code) => {
  throw Object.assign(new Error(code), { code });
};
export const hash = (value) =>
  createHash('sha256')
    .update(typeof value === 'string' ? value : scheduleCanonical(value))
    .digest('hex');
export const canonical = scheduleCanonical;
export function id(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$/.test(value))
    fail('SCHEDULE_DELIVERY_ID');
  return value;
}
export function clockValue(clock) {
  const value = clock();
  if (!Number.isSafeInteger(value) || value < 0 || value > 8e15) fail('SCHEDULE_DELIVERY_CLOCK');
  return value;
}
function instant(value) {
  if (typeof value !== 'string' || !/(?:Z|[+-]\d\d:\d\d)$/.test(value))
    fail('SCHEDULE_DELIVERY_INSTANT');
  const time = Date.parse(value);
  if (!Number.isSafeInteger(time) || time < 0) fail('SCHEDULE_DELIVERY_INSTANT');
  return time;
}
function text(value, maximum, code) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.includes('\0') ||
    Buffer.byteLength(value) > maximum ||
    Buffer.from(value).toString('utf8') !== value
  )
    fail(code);
  return value.trim();
}
export function owner(session) {
  if (session?.role !== 'owner') fail('SCHEDULE_DELIVERY_NOT_FOUND');
  id(session.workspaceId);
  return session.workspaceId;
}
function keys(value, allowed) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !allowed.includes(key))
  )
    fail('SCHEDULE_DELIVERY_INPUT');
}
const dailyOffsets = { 'Asia/Shanghai': 8 * 3_600_000, UTC: 0 };
export function normalizeTiming(timing, { now, timeZone }) {
  if (!Number.isSafeInteger(now) || now < 0 || now > 8e15 || typeof timeZone !== 'string')
    fail('SCHEDULE_DELIVERY_CLOCK');
  keys(timing, ['kind', 'amount', 'unit', 'at', 'everyMinutes', 'firstAt', 'localTime']);
  try {
    new Intl.DateTimeFormat('en', { timeZone });
  } catch {
    fail('SCHEDULE_DELIVERY_ZONE');
  }
  const timingKeys = {
    relative: ['kind', 'amount', 'unit'],
    once: ['kind', 'at'],
    interval: ['kind', 'everyMinutes', 'firstAt'],
    daily: ['kind', 'localTime']
  };
  if (
    !Object.hasOwn(timingKeys, timing.kind) ||
    Object.keys(timing).some((key) => !timingKeys[timing.kind].includes(key))
  )
    fail('SCHEDULE_DELIVERY_TIMING');
  if (timing.kind === 'relative') {
    const preview = previewScheduleDraft(
      { question: 'Schedule preview', timing },
      { nowMs: now, timeZone }
    );
    return { kind: 'once', firstAt: Date.parse(preview.scheduledAt) };
  }
  if (timing.kind === 'once') {
    const firstAt = instant(timing.at);
    if (firstAt <= now) fail('SCHEDULE_DELIVERY_FUTURE_REQUIRED');
    return { kind: 'once', firstAt };
  }
  if (timing.kind === 'interval') {
    if (
      !Number.isSafeInteger(timing.everyMinutes) ||
      timing.everyMinutes < 1 ||
      timing.everyMinutes > 525_600
    )
      fail('SCHEDULE_DELIVERY_INTERVAL');
    const everyMs = timing.everyMinutes * 60_000;
    const firstAt = timing.firstAt === undefined ? now + everyMs : instant(timing.firstAt);
    if (firstAt <= now) fail('SCHEDULE_DELIVERY_FUTURE_REQUIRED');
    return { kind: 'interval', firstAt, everyMs };
  }
  if (timing.kind === 'daily') {
    if (!Object.hasOwn(dailyOffsets, timeZone)) fail('SCHEDULE_DELIVERY_DAILY_ZONE_UNSUPPORTED');
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(timing.localTime ?? ''))
      fail('SCHEDULE_DELIVERY_LOCAL_TIME');
    // The original owner preview remains authoritative for its daily zone.
    if (timeZone === 'Asia/Shanghai')
      previewScheduleDraft({ question: 'Schedule preview', timing }, { nowMs: now, timeZone });
    const [hours, minutes] = timing.localTime.split(':').map(Number);
    const offset = dailyOffsets[timeZone];
    const start = Math.floor((now + offset) / 86_400_000) * 86_400_000 - offset;
    let firstAt = start + hours * 3_600_000 + minutes * 60_000;
    if (firstAt <= now) firstAt += 86_400_000;
    return { kind: 'daily', firstAt, everyMs: 86_400_000, localTime: timing.localTime };
  }
  fail('SCHEDULE_DELIVERY_TIMING');
}
export function after(timing, time) {
  if (timing.kind === 'once') return timing.firstAt > time ? timing.firstAt : null;
  const steps = Math.max(0, Math.floor((time - timing.firstAt) / timing.everyMs) + 1);
  const result = timing.firstAt + steps * timing.everyMs;
  if (!Number.isSafeInteger(result) || result > 8e15) fail('SCHEDULE_DELIVERY_TIME_RANGE');
  return result;
}
export function normalizeDefinition(input, { now, timeZone, emailBinding }) {
  keys(input, ['title', 'question', 'timing', 'emailEnabled', 'maxLatenessMs', 'briefing']);
  const briefing = input.briefing ?? null;
  if (briefing !== null && !['morning', 'evening'].includes(briefing))
    fail('SCHEDULE_DELIVERY_BRIEFING');
  const title = text(
    input.title ?? (briefing === 'morning' ? '早报' : briefing === 'evening' ? '晚报' : '定时研究'),
    240,
    'SCHEDULE_DELIVERY_TITLE'
  );
  const question = text(input.question, 12_000, 'SCHEDULE_DELIVERY_QUESTION');
  const timing = normalizeTiming(
    input.timing ??
      (briefing ? { kind: 'daily', localTime: briefing === 'morning' ? '09:00' : '20:00' } : null),
    { now, timeZone }
  );
  const maxLatenessMs = input.maxLatenessMs ?? 60_000;
  if (!Number.isSafeInteger(maxLatenessMs) || maxLatenessMs < 1 || maxLatenessMs > 3_600_000)
    fail('SCHEDULE_DELIVERY_LATENESS');
  if (input.emailEnabled !== undefined && typeof input.emailEnabled !== 'boolean')
    fail('SCHEDULE_DELIVERY_EMAIL');
  const enabled = input.emailEnabled === true;
  if (enabled && (!emailBinding || emailBinding.verified !== true || emailBinding.enabled !== true))
    fail('SCHEDULE_DELIVERY_DESTINATION_UNAVAILABLE');
  const email = enabled
    ? {
        enabled: true,
        recipientRef: id(emailBinding.recipientRef),
        revision: id(emailBinding.revision)
      }
    : { enabled: false };
  return {
    schemaVersion: PROFILE,
    title,
    question,
    timing,
    timeZone,
    maxLatenessMs,
    briefing,
    email
  };
}
export function occurrenceSchedule(task, due) {
  return {
    scheduleId: 'delivery-' + hash([task.workspaceId, task.taskId]),
    definitionRevision: task.revision,
    scheduledInstant: new Date(due).toISOString(),
    timeZone: task.definition.timeZone,
    maxLatenessMs: task.definition.maxLatenessMs
  };
}
export function occurrenceIdentity(task, due) {
  const schedule = occurrenceSchedule(task, due);
  const runId = scheduleRunId(schedule).slice('schedule-'.length);
  return { occurrenceId: runId, runId, schedule };
}
export function verifiedReport(report, runId, occurrence) {
  if (
    !report ||
    report.runId !== runId ||
    typeof report.text !== 'string' ||
    !report.text.trim() ||
    Buffer.byteLength(report.text) > 128_000 ||
    Buffer.from(report.text).toString('utf8') !== report.text ||
    !/^[a-f0-9]{64}$/.test(report.sha256 ?? '') ||
    hash(report.text) !== report.sha256 ||
    typeof report.revisionId !== 'string' ||
    !report.revisionId ||
    report.revisionId.length > 512
  )
    fail('SCHEDULE_DELIVERY_REPORT_INVALID');
  let source;
  if (Object.hasOwn(report, 'source')) {
    if (
      !occurrence ||
      occurrence.runId !== runId ||
      occurrenceIdentity(occurrence, occurrence.due).occurrenceId !== occurrence.occurrenceId ||
      occurrence.occurrenceId !== runId
    )
      fail('SCHEDULE_DELIVERY_REPORT_INVALID');
    source = ownerScheduleReportSource(
      report.source,
      occurrence.workspaceId,
      occurrence.occurrenceId,
      report.revisionId
    );
  }
  return {
    runId,
    revisionId: report.revisionId,
    sha256: report.sha256,
    text: report.text,
    ...(source ? { source } : {})
  };
}
export function publicTask(row) {
  return (
    row && {
      workspaceId: row.workspace_id,
      taskId: row.task_id,
      revision: Number(row.revision),
      state: row.state,
      definition: row.definition,
      nextDue: row.next_due === null ? null : Number(row.next_due),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at)
    }
  );
}
export function publicOccurrence(row) {
  if (!row) return null;
  const delivery = row.delivery ?? null;
  return {
    occurrenceId: row.occurrence_id,
    taskId: row.task_id,
    revision: Number(row.revision),
    due: Number(row.due),
    runId: row.run_id,
    definition: row.definition,
    status: row.status,
    generationCode: row.generation_code,
    cancelRequested: row.cancel_requested,
    claimToken: row.claim_token,
    claimedAt: row.claimed_at === null ? null : Number(row.claimed_at),
    report: row.report,
    preparation: row.preparation ?? { status: 'not-required' },
    delivery: delivery && { ...delivery, delivered: delivery.status === 'delivered' }
  };
}

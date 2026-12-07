const clockPattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const units = { minute: 60_000, hour: 3_600_000 };
const fail = (code) => {
  throw Object.assign(new Error(code), { code });
};
const keysAre = (value, keys) =>
  value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.keys(value).sort().join(',') === keys;

// Build a preview at the trusted host clock. Do not interpret model text as
// authorization, create any job here, or take a recipient from intent output.
export function previewScheduleDraft(input, { nowMs, timeZone }) {
  if (
    !keysAre(input, 'question,timing') ||
    typeof input.question !== 'string' ||
    !input.question.trim() ||
    input.question.includes('\0') ||
    Buffer.byteLength(input.question) > 12_000
  )
    fail('SCHEDULE_DRAFT_INVALID');
  if (!Number.isSafeInteger(nowMs) || typeof timeZone !== 'string') fail('SCHEDULE_DRAFT_CLOCK');
  try {
    new Intl.DateTimeFormat('en', { timeZone });
    new Date(nowMs).toISOString();
  } catch {
    fail('SCHEDULE_DRAFT_CLOCK');
  }
  const timing = input.timing;
  if (timing?.kind === 'relative') {
    if (
      !keysAre(timing, 'amount,kind,unit') ||
      !Object.hasOwn(units, timing.unit) ||
      !Number.isSafeInteger(timing.amount) ||
      timing.amount < 1
    )
      fail('SCHEDULE_DRAFT_DELAY');
    const delayMs = timing.amount * units[timing.unit],
      scheduled = nowMs + delayMs;
    if (delayMs > 30 * 24 * units.hour || !Number.isSafeInteger(scheduled) || scheduled > 8.64e15)
      fail('SCHEDULE_DRAFT_DELAY');
    return {
      kind: 'once',
      state: 'draft',
      question: input.question.trim(),
      timeZone,
      scheduledAt: new Date(scheduled).toISOString(),
      emailEnabled: false
    };
  }
  if (timing?.kind === 'daily') {
    if (
      !keysAre(timing, 'kind,localTime') ||
      typeof timing.localTime !== 'string' ||
      !clockPattern.test(timing.localTime)
    )
      fail('SCHEDULE_DRAFT_LOCAL_TIME');
    // Do not silently relabel a time the current Watch backend cannot honor.
    if (timeZone !== 'Asia/Shanghai') fail('SCHEDULE_DRAFT_WATCH_ZONE_UNSUPPORTED');
    return {
      kind: 'daily-watch',
      state: 'draft',
      question: input.question.trim(),
      timeZone,
      localTime: timing.localTime,
      emailEnabled: false
    };
  }
  fail('SCHEDULE_DRAFT_TIMING_UNSUPPORTED');
}

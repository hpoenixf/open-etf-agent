import type { WatchDefinition } from '../schedule/daily-watch.mts';

export const DAILY_TIME_ZONE = 'Asia/Shanghai';
const clock = new Intl.DateTimeFormat('sv-SE', {
  timeZone: DAILY_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
});
const zone = new Intl.DateTimeFormat('en', {
  timeZone: DAILY_TIME_ZONE,
  timeZoneName: 'longOffset'
});
const pickDay = (now: number) => clock.format(now);
export const watchIdPattern = /^w[0-9a-f]{24}$/;
const timeInput = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
export const statusMap = new Set(['submitted', 'completed', 'failed', 'cancelled', 'unknown']);
export function reject(status: number, code: string): never {
  throw Object.assign(new Error(code), { status, code });
}

export function dailySlot(now: number, localTime: string) {
  const date = pickDay(now);
  const offset = zone.formatToParts(now).find((p) => p.type === 'timeZoneName')?.value;
  if (!offset || !/^GMT[+-]\d\d:\d\d$/.test(offset) || !timeInput.test(localTime))
    reject(400, 'GUI_DAILY_TIME_INVALID');
  return { date, instant: Date.parse(date + 'T' + localTime + ':00' + offset.slice(3)) };
}

type WatchInput = {
  enabled: boolean;
  localTime: string;
  question: string;
  requestId?: string;
  emailEnabled?: boolean;
  digestEnabled?: boolean;
};
export type WatchRow = WatchDefinition & {
  email_enabled: number;
  email_version: string | null;
  digest_version: string | null;
  config_version: string | null;
  after_ms: number;
  email_confirmed_at_ms: number | null;
  provider_revision?: bigint | number;
  provider_approval?: string | null;
};
export type OccurrenceRow = {
  watch_id: string;
  day: string;
  instant: number;
  conversation_id: string;
  message_id: string;
  run_id: string | null;
  question: string;
  baseline: string | null;
  email_state: string;
  status: string;
};
export type Binding = { watchId: string; date: string };
export type BaselineCandidate = {
  date: string;
  conversationId: string;
  messageId: string;
  runId: string;
};
export type ReadOptions = {
  emailVersion?: string | null;
  configVersion?: string | null;
  digestVersion?: string | null;
  fullWatchEmail?: boolean;
};
export type TrialWatchClaim = {
  watchId: string;
  date: string;
  revision: number;
  scheduledAtMs: number;
  question: string;
};
export type ClaimOptions = {
  allowTrial?: (occurrence: TrialWatchClaim) => boolean;
  recurringOpenAIProjectId?: string;
  perWatchEmail?: boolean;
  fullWatchEmail?: boolean;
  emailVersion?: string | null;
};

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
export function watchInput(value: unknown): WatchInput {
  if (
    !record(value) ||
    ![
      'enabled,localTime,question',
      'emailEnabled,enabled,localTime,question',
      'emailEnabled,enabled,localTime,question,requestId',
      'enabled,localTime,question,requestId',
      'digestEnabled,enabled,localTime,question',
      'digestEnabled,enabled,localTime,question,requestId'
    ].includes(Object.keys(value).sort().join(',')) ||
    (value.digestEnabled !== undefined && typeof value.digestEnabled !== 'boolean') ||
    (value.emailEnabled !== undefined && typeof value.emailEnabled !== 'boolean') ||
    (value.requestId !== undefined &&
      (typeof value.requestId !== 'string' || !watchIdPattern.test(value.requestId))) ||
    typeof value.localTime !== 'string' ||
    !timeInput.test(value.localTime) ||
    typeof value.enabled !== 'boolean' ||
    typeof value.question !== 'string' ||
    !value.question.trim() ||
    Buffer.byteLength(value.question) > 12000 ||
    value.question.includes('\0') ||
    Buffer.from(value.question).toString('utf8') !== value.question
  )
    reject(400, 'GUI_DAILY_WATCH_INVALID');
  return {
    question: value.question,
    enabled: value.enabled,
    localTime: value.localTime,
    requestId: value.requestId,
    digestEnabled: value.digestEnabled,
    emailEnabled: value.emailEnabled
  };
}
export function show(row: WatchRow) {
  return {
    id: row.id,
    question: row.question,
    localTime: row.local_time,
    timeZone: DAILY_TIME_ZONE,
    enabled: row.enabled === 1,
    emailEnabled: row.email_enabled === 1
  };
}
export function occurrence(row: OccurrenceRow) {
  return {
    date: row.day,
    scheduledAt: new Date(row.instant).toISOString(),
    conversationId: row.conversation_id,
    messageId: row.message_id,
    runId: row.run_id,
    ...(row.baseline ? { baseline: JSON.parse(row.baseline) as unknown } : {}),
    emailStatus: row.email_state,
    status: row.status === 'claimed' ? 'unknown' : row.status
  };
}

export function watchView(
  row: WatchRow,
  history: OccurrenceRow[],
  { emailVersion = null, configVersion = null, digestVersion = null }: ReadOptions
) {
  return {
    ...show(row),
    digestEnabled: row.digest_version != null,
    digestConfirmed: digestVersion !== null && row.digest_version === digestVersion,
    emailConfirmed: emailVersion !== null && row.email_version === emailVersion,
    requiresReview: row.enabled === 1 && row.config_version !== configVersion,
    history: history.map(occurrence)
  };
}
export function dueWatch(
  row: WatchRow,
  time: number,
  configVersion: string | null,
  { perWatchEmail = true, fullWatchEmail = false, emailVersion = null }: ClaimOptions
) {
  const { date, instant } = dailySlot(time, row.local_time);
  // No catch-up for earlier calendar days or when first enabling/editing a
  // watch after the slot. Keep one occurrence identity even after edits.
  if (instant > time || instant < row.after_ms || row.config_version !== configVersion) return null;
  const conversationId = 'daily-' + row.id + '-' + date.slice(0, 4),
    messageId = 'day-' + date;
  const emailAllowed =
    perWatchEmail &&
    row.email_enabled &&
    (!fullWatchEmail ||
      (emailVersion !== null &&
        row.email_version === emailVersion &&
        row.email_confirmed_at_ms !== null &&
        row.email_confirmed_at_ms <= instant));
  return { date, instant, conversationId, messageId, emailAllowed };
}
export function watchEmail(row: OccurrenceRow) {
  const label = /^(?:【(早报|晚报)】|(早报|晚报)(?:[：:]|\r?\n|$))/u.exec(row.question);
  return {
    ...occurrence(row),
    watchId: row.watch_id,
    ...(label ? { briefLabel: label[1] ?? label[2] } : {})
  };
}

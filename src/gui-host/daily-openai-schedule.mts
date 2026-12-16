// A trusted operator grants a bounded call to future occurrences of one Watch
// definition. This is independent of the one-occurrence, synthetic trial.
import { createHash } from 'node:crypto';
import { dailyBriefLabel } from '../conversation/daily-context.mts';
import {
  OPENAI_RESPONSES_ENDPOINT,
  OPENAI_RESPONSES_MODEL
} from '../providers/openai-responses.mts';
import { watchIdPattern, type WatchRow } from './daily-watch.mts';
import { SCHEDULED_DAILY_OPENAI, type DailyOpenAIBinding } from './daily-openai-permit.mts';
export const REVOKED_DAILY_OPENAI = 'revoked';
const DAY_MS = 86_400_000;
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const hex = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const integer = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
const exact = (value: unknown, names: readonly string[]): value is Record<string, unknown> =>
  !!value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.keys(value).length === names.length &&
  names.every((key) => Object.hasOwn(value, key));

type WatchAuthority = {
  projectId: string;
  configSha256: string;
};
type RouteGrant = {
  route: 'openai-responses@1';
  model: typeof OPENAI_RESPONSES_MODEL;
  approvedData: 'watch-request-no-owner-sources@1';
  approvedCost: 'one-bounded-model-call@1';
  maxInputBytes: number;
  maxOutputTokens: number;
  startsAtMs: number;
  expiresAtMs: number;
};
type Grant = WatchAuthority &
  RouteGrant & {
    watchId: string;
    scheduleSha256: string;
    confirmedAtMs: number;
  };

export function watchProviderRevision(row: WatchRow) {
  return digest(
    JSON.stringify([
      'daily-watch-provider-definition@1',
      row.id,
      digest(row.question),
      row.question_revision,
      String(row.provider_revision ?? 'unmigrated'),
      row.local_time,
      row.enabled,
      row.config_version,
      Number(row.after_ms),
      row.email_enabled,
      row.digest_version
    ])
  );
}
const grantFields = [
  'route',
  'model',
  'approvedData',
  'approvedCost',
  'maxInputBytes',
  'maxOutputTokens',
  'startsAtMs',
  'expiresAtMs'
] as const;

function validGrant(
  value: Record<string, unknown>,
  now: number
): value is Record<string, unknown> & RouteGrant {
  return (
    value.route === 'openai-responses@1' &&
    value.model === OPENAI_RESPONSES_MODEL &&
    value.approvedData === 'watch-request-no-owner-sources@1' &&
    value.approvedCost === 'one-bounded-model-call@1' &&
    integer(value.maxInputBytes, 1024, 32_768) &&
    integer(value.maxOutputTokens, 256, 1024) &&
    integer(value.startsAtMs, now + 1, now + 30 * DAY_MS) &&
    integer(value.expiresAtMs, value.startsAtMs + 1, now + 90 * DAY_MS)
  );
}
const validWatch = (watch: WatchRow, authority: WatchAuthority) =>
  watchIdPattern.test(watch.id) &&
  watch.enabled === 1 &&
  watch.email_enabled === 0 &&
  watch.digest_version === null &&
  watch.config_version === authority.configSha256 &&
  Boolean(dailyBriefLabel(watch.question));

export function originateScheduledDailyOpenAI(
  authority: WatchAuthority,
  watch: WatchRow,
  expected: string,
  approved: unknown,
  confirmedAtMs: number,
  maxOutputTokens: number
): string | null {
  const revision = watchProviderRevision(watch);
  if (
    expected !== revision ||
    !validWatch(watch, authority) ||
    !exact(approved, grantFields) ||
    !validGrant(approved, confirmedAtMs) ||
    approved.maxOutputTokens > maxOutputTokens
  )
    return null;
  // Fixed key order and a closed shape; no prompt, API key, or recipient in policy.
  const grant: Grant = {
    projectId: authority.projectId,
    configSha256: authority.configSha256,
    watchId: watch.id,
    scheduleSha256: revision,
    confirmedAtMs,
    route: approved.route,
    model: approved.model,
    approvedData: approved.approvedData,
    approvedCost: approved.approvedCost,
    maxInputBytes: approved.maxInputBytes,
    maxOutputTokens: approved.maxOutputTokens,
    startsAtMs: approved.startsAtMs,
    expiresAtMs: approved.expiresAtMs
  };
  return JSON.stringify(grant);
}

export function bindScheduledDailyOpenAI(
  authority: WatchAuthority,
  watch: WatchRow,
  grant: string,
  scheduledAtMs: number,
  now: number
): DailyOpenAIBinding | null {
  if (!validWatch(watch, authority) || grant === REVOKED_DAILY_OPENAI || grant.length > 2048)
    return null;
  let value: unknown;
  try {
    value = JSON.parse(grant);
  } catch {
    return null;
  }
  if (
    !exact(value, [
      ...grantFields,
      'projectId',
      'configSha256',
      'watchId',
      'scheduleSha256',
      'confirmedAtMs'
    ]) ||
    value.projectId !== authority.projectId ||
    value.configSha256 !== authority.configSha256 ||
    !hex(value.configSha256) ||
    value.watchId !== watch.id ||
    value.scheduleSha256 !== watchProviderRevision(watch) ||
    !integer(value.confirmedAtMs, 1, scheduledAtMs - 1) ||
    !validGrant(value, value.confirmedAtMs) ||
    !integer(scheduledAtMs, value.startsAtMs, value.expiresAtMs - 1) ||
    !integer(now, scheduledAtMs, Math.min(value.expiresAtMs, scheduledAtMs + 30 * 60_000) - 1)
  )
    return null;
  const expiresAtMs = Math.min(value.expiresAtMs, scheduledAtMs + 30 * 60_000);
  return Object.freeze({
    profile: SCHEDULED_DAILY_OPENAI,
    scheduleSha256: watchProviderRevision(watch),
    approvedData: value.approvedData,
    approvedCost: value.approvedCost,
    approvalSha256: digest(JSON.stringify([SCHEDULED_DAILY_OPENAI, grant, scheduledAtMs])),
    projectId: authority.projectId,
    configSha256: authority.configSha256,
    watchId: watch.id,
    revision: watch.question_revision,
    questionSha256: digest(watch.question),
    scheduledAtMs,
    confirmedAtMs: Number(value.confirmedAtMs),
    expiresAtMs,
    endpoint: OPENAI_RESPONSES_ENDPOINT,
    model: OPENAI_RESPONSES_MODEL,
    serviceTier: 'default',
    maxModelCalls: 1,
    maxInputBytes: value.maxInputBytes,
    maxOutputTokens: value.maxOutputTokens
  });
}

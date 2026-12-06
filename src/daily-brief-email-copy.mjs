import { prepareScheduledSmtp } from './scheduled-smtp.mjs';

const prefix = 'ETF_DAILY_BRIEF_COPY_';

// This is operator-side verification, never a recipient supplied by a Watch
// or the browser. Configuration requires a lower bound to prevent backfill.
export function prepareDailyBriefEmailCopy(env, primary, smtpOptions) {
  const to = env[prefix + 'VERIFIED_TO'];
  const version = env[prefix + 'VERIFIED_TO_VERSION'];
  const after = env[prefix + 'AFTER'];
  if ([to, version, after].every((value) => value === undefined)) return null;
  const since = Date.parse(after ?? '');
  if (
    !primary ||
    typeof to !== 'string' ||
    to.toLowerCase() === primary.resolveDestination().address.toLowerCase() ||
    !version ||
    !Number.isFinite(since) ||
    new Date(since).toISOString() !== after
  ) {
    throw Object.assign(new Error('DAILY_BRIEF_COPY_CONFIG_INVALID'), {
      code: 'DAILY_BRIEF_COPY_CONFIG_INVALID'
    });
  }
  const adapter = prepareScheduledSmtp(
    {
      ...env,
      ETF_SCHEDULED_SMTP_VERIFIED_TO: to,
      ETF_SCHEDULED_SMTP_VERIFIED_TO_VERSION: version
    },
    smtpOptions
  );
  if (!adapter) throw new Error('DAILY_BRIEF_COPY_CONFIG_INVALID');
  return { since, ...adapter };
}

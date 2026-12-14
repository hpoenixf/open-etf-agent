import type { DigestRow } from './daily-digest.mts';
type DigestJob = {
  projectDir: string;
  ownerId: string;
  date: string;
  rows: DigestRow[];
  signal: AbortSignal;
  confirmed: () => boolean;
  confirmCurrent?: () => Promise<boolean>;
};
import { createHash } from 'node:crypto';
import { createDailyDigestHook, inspectDailyDigestEmail } from '../schedule/daily-digest-email.mts';
import { prepareScheduledSmtp } from '../schedule/smtp.mts';

function fail(): never {
  throw Object.assign(new Error('GUI_DAILY_DIGEST_CONFIG_INVALID'), {
    code: 'GUI_DAILY_DIGEST_CONFIG_INVALID'
  });
}

// Operator-only: no browser form can select hostname, credentials, origin, or
// recipient. Never fall back to per-watch mail when Resend is requested.
export function prepareOwnerDailyDigest(
  env: NodeJS.ProcessEnv,
  smtpOptions?: Parameters<typeof prepareScheduledSmtp>[1]
) {
  const enabled = env.ETF_DAILY_DIGEST_ENABLED;
  if (enabled === undefined || enabled === '0') return null;
  if (enabled !== '1' || env.ETF_SCHEDULED_SMTP_PROFILE !== 'resend-smtp') fail();
  const adapter = prepareScheduledSmtp(env, smtpOptions);
  if (!adapter) fail();
  const recipient = adapter.resolveDestination();
  const ownerOrigin = env.ETF_DAILY_DIGEST_OWNER_ORIGIN;
  const mode = env.ETF_DAILY_DIGEST_CONTENT ?? 'links-only';
  if (!['links-only', 'full-report'].includes(mode)) fail();
  createDailyDigestHook({
    ownerOrigin,
    mode,
    transport: adapter.transport,
    readOriginal: undefined,
    resolveConfirmedDestination: () => null
  }); // Validate declared origin at startup.
  const version =
    'digest-resend-' +
    createHash('sha256')
      .update(
        JSON.stringify([recipient.version, ownerOrigin, ...(mode === 'full-report' ? [mode] : [])])
      )
      .digest('hex');
  return Object.freeze({
    version,
    contentMode: mode,
    recipientPreview: recipient.address.replace(/^(.).*@/, '$1***@'),
    inspect: inspectDailyDigestEmail,
    deliver(job: DigestJob) {
      const hook = createDailyDigestHook({
        ownerOrigin,
        mode,
        transport: adapter.transport,
        readOriginal: undefined,
        resolveConfirmedDestination: async (selector: Pick<DigestJob, 'ownerId' | 'date'>) =>
          selector.ownerId === job.ownerId &&
          selector.date === job.date &&
          (job.confirmCurrent ? await job.confirmCurrent() : job.confirmed())
            ? recipient
            : null
      });
      return hook(job);
    }
  });
}

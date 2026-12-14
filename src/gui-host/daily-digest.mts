import type { dailySlot as computeDailySlot } from './daily-watch.mts';
export type DigestConfig = {
  local_time: string;
  enabled: number;
  after_ms: number;
  recipient_version: string | null;
};
export type DigestDay = {
  recipient_version: string;
  status: string;
  instant: number;
  rows_json: string;
};
export type SlotWatch = {
  id: string;
  local_time: string;
  enabled: number;
  config_version: string | null;
  after_ms: number;
  status: string | null;
  conversation_id: string | null;
  message_id: string | null;
  run_id: string | null;
};
export type DigestRow = {
  watchId: string;
  localTime: string;
  status: string;
  conversationId?: string;
  messageId?: string;
  runId?: string;
};
// Shared digest validation and projection. The active ledger alone owns
// claiming a local day and freezing its rows.
const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
function fail(status: number, code: string): never {
  throw Object.assign(new Error(code), { status, code });
}

export function validateDigest(
  input: unknown,
  recipientVersion: string | null
): asserts input is { enabled: boolean; localTime: string } {
  if (
    !input ||
    typeof input !== 'object' ||
    !('enabled' in input) ||
    !('localTime' in input) ||
    Array.isArray(input) ||
    Object.keys(input).sort().join(',') !== 'enabled,localTime' ||
    typeof input.enabled !== 'boolean' ||
    typeof input.localTime !== 'string' ||
    !time.test(input.localTime)
  )
    fail(400, 'GUI_DIGEST_INVALID');
  if (input.enabled && !recipientVersion) fail(409, 'GUI_DIGEST_NOT_CONFIGURED');
}
export function digestRow(
  x: SlotWatch,
  current: number,
  dailySlot: typeof computeDailySlot,
  profileVersion: string | null,
  autorun: boolean
) {
  const start = dailySlot(current, x.local_time).instant;
  let status = x.status;
  if (status === 'claimed') status = 'unknown';
  if (!status)
    status =
      !x.enabled || !autorun || x.config_version !== profileVersion || start < x.after_ms
        ? 'not-run'
        : start > current
          ? 'not-run'
          : 'pending';
  const row: DigestRow = { watchId: x.id, localTime: x.local_time, status };
  if (status === 'completed') {
    if (x.conversation_id && x.message_id && x.run_id)
      Object.assign(row, {
        conversationId: x.conversation_id,
        messageId: x.message_id,
        runId: x.run_id
      });
    else row.status = 'missing';
  }
  return row;
}

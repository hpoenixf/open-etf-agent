import { createHash } from 'node:crypto';

// Both daily ledgers supply this projection. Delivery and occurrence state
// must not affect whether a previously selected set of watches is current.
export type WatchDefinition = {
  id: string;
  question: string;
  local_time: string;
  enabled: number;
  question_revision: number;
};
export type WatchGuard = { expectedHash: string | null };

// Existing recommendation batches depend on the @2 tag, key order and ID sort.
export function watchSnapshot(rows: readonly WatchDefinition[]) {
  const schedules = rows
    .map((row) => ({
      id: row.id,
      question: row.question,
      localTime: row.local_time,
      enabled: row.enabled === 1,
      revision: row.question_revision
    }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const scheduleSetHash = createHash('sha256')
    .update(JSON.stringify(['home-watch-set@2', schedules]))
    .digest('hex');
  return { schedules, scheduleSetHash };
}
export type WatchSnapshot = ReturnType<typeof watchSnapshot>;

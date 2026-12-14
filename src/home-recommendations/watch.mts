import { createHash } from 'node:crypto';
import type { WatchRow } from '../gui-host/daily-watch.mts';

export type WatchDefinition = Pick<
  WatchRow,
  'id' | 'question' | 'local_time' | 'enabled' | 'question_revision'
>;
export type WatchGuard = { expectedHash: string | null };
// Hash the exact same definitions from which the trusted host makes short
// summaries. Occurrences, mail delivery and other volatile state are excluded.
export function snapshot(rows: WatchDefinition[]) {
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
export type Snapshot = ReturnType<typeof snapshot>;

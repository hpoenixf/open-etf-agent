import { z } from 'zod';
import {
  dailySlot,
  watchIdPattern,
  type WatchRow,
  type OccurrenceRow
} from '../gui-host/daily-watch.mts';
import { checkCalendar, marketDay, type Calendar } from './watch-calendar.mts';

type Schedule = Pick<WatchRow, 'id' | 'after_ms' | 'local_time' | 'enabled'> & {
  owner: string;
  targets: number;
};
type Attempt = Pick<OccurrenceRow, 'watch_id' | 'day' | 'instant' | 'status' | 'email_state'> & {
  owner: string;
  at: number;
  covered: number;
  reviews: number;
  changed: boolean | null;
};
type Diagnostic = {
  now: number;
  from: number;
  owner: string;
  watchId: string;
  calendar: Calendar;
  configurations: Schedule[];
  attempts: Attempt[];
  heartbeats: { owner: string; at: number }[];
};
const status = z.enum(['claimed', 'submitted', 'completed', 'failed', 'cancelled', 'unknown']);
const delivery = z.enum([
  'off',
  'pending',
  'accepted',
  'not-dispatched',
  'unknown',
  'unavailable',
  'failed',
  'delivered'
]);
const integer = z.int().nonnegative();
const dayMs = 86400000;
export function diagnoseWatch(input: Diagnostic) {
  const { from, now, owner, watchId } = input;
  integer.parse(from);
  integer.parse(now);
  if (
    typeof owner !== 'string' ||
    !owner ||
    typeof watchId !== 'string' ||
    !watchIdPattern.test(watchId) ||
    now < from ||
    now - from > 366 * dayMs
  )
    throw Error('Invalid diagnostic scope');
  const calendar = checkCalendar(input.calendar);
  const trading = new Map(calendar.days.map((d) => [d.date, d.trading]));
  const local = marketDay(calendar.zone);
  const configs = input.configurations
    .filter((c) => c.owner === owner && c.id === watchId)
    .sort((a, b) => a.after_ms - b.after_ms);
  for (const [index, c] of configs.entries()) {
    integer.parse(c.after_ms);
    integer.positive().parse(c.targets);
    if (![0, 1].includes(c.enabled) || configs[index - 1]?.after_ms === c.after_ms)
      throw Error('Ambiguous watch history');
  }
  if (!configs.length) throw Error('Watch not available');
  const rows = [];
  const gaps: string[] = [];
  let next: number | null = null;
  const lastDay = calendar.days.at(-1)!.date;
  // Daily schedules stay in their configured Shanghai slots. Only eligibility uses market dates.
  const start = dailySlot(from, '00:00').instant;
  for (let midnight = start; midnight <= now + 367 * dayMs; midnight += dayMs) {
    if (midnight > now && local(midnight) > lastDay) break;
    // The ledger admits at most one occurrence per watch and local day.
    // Prefer a recorded eligible slot when a later edit moves today's schedule.
    const valid = configs.filter((c, i) => {
      const due = dailySlot(midnight, c.local_time).instant;
      return (
        c.enabled === 1 && c.after_ms <= due && (!configs[i + 1] || configs[i + 1].after_ms > due)
      );
    });
    const config =
      valid.find((c) =>
        input.attempts.some(
          (a) =>
            a.owner === owner &&
            a.watch_id === watchId &&
            a.at <= now &&
            a.instant === dailySlot(midnight, c.local_time).instant
        )
      ) ?? valid[0];
    if (!config || config.enabled !== 1) continue;
    const { date, instant } = dailySlot(midnight, config.local_time);
    if (instant < from) continue;
    const eligible = trading.get(local(instant));
    if (eligible === undefined) {
      if (instant <= now) gaps.push(date);
      continue;
    }
    if (!eligible) continue;
    if (instant > now) {
      next = instant;
      break;
    }
    const targets = integer.positive().parse(config.targets);
    const history = input.attempts
      .filter(
        (r) =>
          r.owner === owner &&
          r.watch_id === watchId &&
          r.day === date &&
          r.instant === instant &&
          r.at >= instant &&
          r.at <= now
      )
      .sort((a, b) => a.at - b.at)
      .map((r) => ({
        at: integer.parse(r.at),
        status: status.parse(r.status),
        delivery: delivery.parse(r.email_state),
        covered: integer.max(targets).parse(r.covered),
        reviews: integer.parse(r.reviews),
        changed: z.boolean().nullable().parse(r.changed)
      }));
    const last = history.at(-1);
    const reason = !last
      ? 'not-started'
      : last.status !== 'completed'
        ? last.status === 'failed'
          ? 'failed'
          : 'unresolved'
        : !last.covered
          ? 'no-data'
          : last.covered < targets
            ? 'partial'
            : ['failed', 'not-dispatched', 'unavailable'].includes(last.delivery)
              ? 'delivery-failed'
              : last.delivery === 'unknown'
                ? 'delivery-unknown'
                : last.changed === null
                  ? 'unchecked'
                  : last.changed
                    ? 'changed'
                    : 'unchanged';
    rows.push({
      date,
      instant,
      reason,
      targets,
      history,
      covered: last?.covered ?? 0,
      delivery: last?.delivery ?? 'no-record',
      reviews: history.reduce((n, a) => n + a.reviews, 0),
      complete: last?.status === 'completed' && last.covered === targets
    });
  }
  const deliveries = Object.fromEntries(
    Object.entries(Object.groupBy(rows, (r) => r.delivery)).map(([k, v]) => [k, v!.length])
  );
  return {
    watchId,
    calendarVersion: calendar.version,
    gaps,
    rows,
    next,
    heartbeat: input.heartbeats
      .filter((h) => h.owner === owner && h.at <= now)
      .reduce<number | null>((v, h) => Math.max(v ?? 0, integer.parse(h.at)), null),
    lastSuccess: rows
      .flatMap((r) => r.history)
      .filter((a) => a.status === 'completed')
      .reduce<number | null>((v, a) => Math.max(v ?? 0, a.at), null),
    planned: rows.length,
    ran: rows.filter((r) => r.history.length).length,
    complete: rows.filter((r) => r.complete).length,
    deliveries,
    reviews: rows.reduce((n, r) => n + r.reviews, 0)
  };
}

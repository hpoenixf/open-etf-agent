import { z } from 'zod';
import { followUpInstant } from './follow-up-due.mts';

export const instant = z.string().refine(followUpInstant);
export const tag = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}$/);
const metric = z.enum(['fee', 'close', 'unit-nav', 'sector-weight']);
const day = z.strictObject({
  date: z.iso.date(),
  trading: z.boolean(),
  // Observation day may precede the publication day for cross-market funds.
  observedOn: z.iso.date().optional(),
  opens: instant.optional(),
  expires: instant.optional(),
  recess: z.tuple([instant, instant]).optional()
});
export const calendarSchema = z.strictObject({
  market: tag,
  zone: z.string().min(1),
  version: tag,
  metric,
  days: z.array(day).min(1)
});
export const observationSchema = z.strictObject({
  instrument: tag,
  metric,
  source: tag,
  version: tag,
  observedOn: z.iso.date(),
  disclosed: instant.nullable(),
  fetched: instant,
  status: z.enum(['ok', 'missing', 'failed', 'stale']),
  value: z.number().nonnegative().nullable(),
  unit: z.enum(['bp', 'percent', 'currency-per-share'])
});
export type Calendar = z.infer<typeof calendarSchema>;
export type Observation = z.infer<typeof observationSchema>;
export function marketDay(zone: string) {
  const formatter = new Intl.DateTimeFormat('sv-SE', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });
  return (time: string | number) => formatter.format(new Date(time));
}
export function checkCalendar(input: unknown) {
  const calendar = calendarSchema.parse(input);
  const local = marketDay(calendar.zone);
  for (const [i, d] of calendar.days.entries()) {
    if (i && calendar.days[i - 1].date >= d.date) throw Error('Unordered calendar');
    if (!d.trading) {
      if (d.opens || d.expires || d.observedOn || d.recess)
        throw Error('Closed day with trading window');
      continue;
    }
    if (
      !d.opens ||
      !d.expires ||
      !d.observedOn ||
      d.observedOn > d.date ||
      (calendar.metric === 'close' && d.observedOn !== d.date) ||
      d.opens >= d.expires ||
      local(d.opens) !== d.date ||
      local(d.expires) !== d.date ||
      (d.recess && (d.recess[0] >= d.recess[1] || d.recess.some((t) => local(t) !== d.date)))
    )
      throw Error('Invalid disclosure window');
  }
  return calendar;
}

export function disclosureWindow(raw: Calendar, clock: string, sample: Observation | null) {
  const now = instant.parse(clock);
  const calendar = checkCalendar(raw);
  const local = marketDay(calendar.zone);
  const date = local(now);
  const today = calendar.days.find((d) => d.date === date);
  const row = sample && observationSchema.parse(sample);
  const details = {
    market: calendar.market,
    zone: calendar.zone,
    calendarVersion: calendar.version,
    metric: calendar.metric,
    date,
    expected: today?.observedOn ?? null,
    opens: today?.opens ?? null,
    expires: today?.expires ?? null,
    source: row?.source ?? null,
    observedOn: row?.observedOn ?? null,
    disclosed: row?.disclosed ?? null,
    fetched: row?.fetched ?? null
  };
  const later = calendar.days.find((d) => d.date > date && d.trading)?.opens ?? null;
  const result = (status: string, nextCheck: string | null) => ({ ...details, status, nextCheck });
  if (!today) return result('calendar-unknown', null);
  if (!today.trading) return result('closed', later);
  if (today.recess && now >= today.recess[0] && now < today.recess[1])
    return result('recess', today.recess[1] > today.opens! ? today.recess[1] : today.opens!);
  if (now < today.opens!) return result('waiting', today.opens!);
  if (now >= today.expires!) return result('expired', later);
  if (!row || row.status === 'missing') return result('missing', now);
  if (row.metric !== calendar.metric) return result('metric-mismatch', now);
  if (row.status === 'failed') return result('source-failed', now);
  if (row.status === 'stale' || row.observedOn !== today.observedOn || row.fetched < today.opens!)
    return result('stale', now);
  if (row.disclosed === null || row.value === null) return result('missing', now);
  if (
    row.fetched > now ||
    row.disclosed > now ||
    row.fetched < row.disclosed ||
    local(row.disclosed) < row.observedOn
  )
    return result('invalid-time', now);
  return result('fresh', now);
}

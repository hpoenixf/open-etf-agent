import { z } from 'zod';
import { cashfloor } from '../cashfloor.mts';
import { projectCashEvents } from './cash-events.mts';

export const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,59}$/);
export const cents = z.int().min(0).max(100_000_000_000);
export const ref = z.string().trim().min(1).max(120);
const source = z.strictObject({ kind: z.enum(['manual', 'synthetic', 'document']), ref });
const amount = z.strictObject({ cents, source });
const month = z.int().min(1).max(12);
const event = z
  .strictObject({
    id,
    source,
    kind: z.enum([
      'income',
      'bonus',
      'expense',
      'saving',
      'premium',
      'rent',
      'mortgage',
      'maintenance',
      'commute',
      'move',
      'second-home',
      'tuition',
      'side-income',
      'side-cost'
    ]),
    start: month,
    end: month,
    cents,
    status: z.enum(['confirmed', 'assumed', 'unconfirmed']),
    includedIn: id.optional(),
    includesRent: z.boolean().optional()
  })
  .refine(
    (e) => e.start <= e.end && (!['bonus', 'move', 'tuition'].includes(e.kind) || e.start === e.end)
  );
export const plan = z.strictObject({
  asOf: z.iso.date(),
  assets: z
    .array(
      z.strictObject({
        id,
        kind: z.enum(['liquid-cash', 'restricted']),
        availableFrom: z.iso.date().nullable(),
        cents,
        source
      })
    )
    .min(1)
    .max(128),
  floor: amount,
  desiredSaving: amount.optional(),
  retirement: z
    .strictObject({
      additionalCents: cents,
      currency: z.literal('CNY'),
      timing: z.literal('month-end'),
      start: z.iso.date(),
      source
    })
    .optional(),
  events: z.array(event).max(256)
});
export type Plan = z.infer<typeof plan>;
const decimal = (n: number) => String(Math.floor(n / 100)) + '.' + String(n % 100).padStart(2, '0');
const toCents = (s: string) => Number(s.replace('.', ''));
const income = (e: z.infer<typeof event>) => ['income', 'side-income', 'bonus'].includes(e.kind);
function date(asOf: string, index: number) {
  const d = new Date(asOf);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + index + 1, 0))
    .toISOString()
    .slice(0, 10);
}
export function budget(raw: unknown) {
  const input = plan.parse(raw);
  const { asOf, assets, events } = input;
  if (date(asOf, 0) !== asOf || asOf > '9998-12-31' || asOf < '0100-01-01')
    throw Error('Expected a month-end baseline');
  const ids = new Map(events.map((e) => [e.id, e]));
  if (ids.size !== events.length) throw Error('Duplicate obligation');
  for (const e of events) {
    if (e.includesRent && e.kind !== 'expense')
      throw Error('Rent can only be included in a total expense');
    if (
      e.kind === 'rent' &&
      events.some(
        (parent) =>
          parent.includesRent &&
          parent.start <= e.end &&
          parent.end >= e.start &&
          parent.id !== e.includedIn
      )
    )
      throw Error('Rent already counted');
    if (e.status === 'unconfirmed' && !income(e)) throw Error('Resolve uncertain expense');
    if (e.includedIn) {
      const parent = ids.get(e.includedIn);
      if (
        !parent ||
        parent === e ||
        parent.includedIn ||
        parent.kind !== 'expense' ||
        income(e) ||
        parent.start > e.start ||
        parent.end < e.end
      )
        throw Error('Invalid included expense');
    }
  }
  const from = date(asOf, 1),
    through = date(asOf, 12);
  const expanded = projectCashEvents({
    schemaVersion: 'cash-events@1',
    currency: 'CNY',
    from,
    through,
    events: events
      .filter((e) => !e.includedIn && e.status !== 'unconfirmed')
      .map((e) => ({
        id: e.id,
        actor: 'self',
        currency: 'CNY',
        start: date(asOf, e.start),
        end: date(asOf, e.end),
        frequency: e.start === e.end ? 'once' : 'monthly',
        amount: decimal(e.cents),
        direction: income(e) ? 'inflow' : 'outflow',
        basis: e.status,
        source: e.source
      }))
  });
  const months = Array.from({ length: 12 }, (_, i) => date(asOf, i + 1));
  // Monthly events can start on a short month. Group by civil month, settle at month end.
  const result = cashfloor({
    currency: 'CNY',
    floor: decimal(input.floor.cents),
    openingCashSnapshot: {
      asOf,
      assets: assets.map((a) => {
        if (a.kind === 'liquid-cash' && a.availableFrom !== null)
          throw Error('Liquid cash cannot be restricted');
        return {
          id: a.id,
          kind: a.kind,
          amount: decimal(a.cents),
          ...(a.kind === 'restricted' ? { availableFrom: a.availableFrom } : {}),
          source: {
            kind:
              a.source.kind === 'document'
                ? 'source-evidence'
                : a.source.kind === 'manual'
                  ? 'user-provided'
                  : 'scenario-assumption',
            reference: a.source.ref
          }
        };
      })
    },
    events: expanded.events.map((e) => {
      const index = months.findIndex((d) => d.slice(0, 7) === e.date.slice(0, 7));
      return {
        id: e.id + '@' + e.date,
        month: index + 1,
        status: e.basis,
        amount: (e.direction === 'outflow' ? '-' : '') + decimal(Number(e.amountCents))
      };
    })
  });
  const schedule = months.map((date, i) => {
    const active = result.months[i].events;
    const sum = (out: boolean) =>
      active
        .filter((e) => e.amount.startsWith('-') === out)
        .reduce((n, e) => n + Math.abs(toCents(e.amount)), 0);
    return {
      date,
      incomeCents: sum(false),
      outflowCents: sum(true),
      events: active.map((e) => e.id.split('@')[0])
    };
  });
  const capacity = toCents(result.monthlyAdditional);
  const match = input.retirement?.start === from;
  return {
    input,
    from,
    through,
    formula: 'max(0, min floor((balance - floor) / elapsed months)), zero if opening is short',
    ignored: events.filter((e) => e.status === 'unconfirmed' || e.includedIn).map((e) => e.id),
    retirementGapCents: match ? Math.max(0, input.retirement!.additionalCents - capacity) : null,
    desiredGapCents: input.desiredSaving ? Math.max(0, input.desiredSaving.cents - capacity) : null,
    beyondHorizon: 'unverified',
    result,
    months: result.months.map((m, i) => ({
      ...schedule[i],
      balanceCents: toCents(m.beforeAdditional),
      shortfallCents: toCents(m.baselineShortfall)
    }))
  };
}
export function sensitivity(raw: unknown) {
  const { baseline, changes } = z
    .strictObject({
      baseline: plan,
      changes: z
        .array(z.strictObject({ eventId: id, replacement: event }))
        .min(1)
        .max(24)
    })
    .parse(raw);
  const original = budget(baseline);
  return {
    original,
    alternatives: changes.map(({ eventId, replacement }) => {
      const before = baseline.events.find((e) => e.id === eventId);
      if (!before || replacement.id !== eventId || replacement.status !== 'assumed')
        throw Error('Expected an explicit scenario replacement');
      const after = budget({
        ...baseline,
        events: baseline.events.map((e) => (e === before ? replacement : e))
      });
      return { before, replacement, after };
    })
  };
}

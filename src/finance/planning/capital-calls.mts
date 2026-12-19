import { z } from 'zod';
import { cents, id, ref } from './budget.mts';
import { liquidity } from './liquidity.mts';

const day = z.iso.date();
const notice = z
  .strictObject({
    id: id.max(56),
    revision: z.int().positive(),
    issued: day,
    due: day,
    cents,
    source: ref
  })
  .refine((n) => n.issued <= n.due);
const entry = z.strictObject({
  id,
  date: day,
  cents: cents.positive(),
  confirmed: z.boolean(),
  source: ref
});
const request = z.strictObject({
  fund: id,
  asOf: day,
  currency: z.literal('CNY'),
  commitmentCents: cents.positive(),
  notices: z.array(notice).max(128),
  payments: z.array(entry.extend({ notice: id.nullable() })).max(256),
  distributions: z.array(entry).max(256),
  nav: z
    .strictObject({ asOf: day, cents, source: ref, maxAgeDays: z.int().min(0).max(366) })
    .nullable(),
  liquidCashCents: cents
});
export function capitalCalls(raw: unknown) {
  const data = request.parse(raw);
  const { asOf, notices, payments, distributions, nav, commitmentCents, fund } = data;
  const latest = new Map<string, z.infer<typeof notice>>();
  for (const n of [...notices].sort((a, b) => a.revision - b.revision)) {
    const last = latest.get(n.id);
    if (n.issued > asOf || (last && (n.revision === last.revision || n.issued < last.issued)))
      throw Error('Invalid notice history');
    latest.set(n.id, n);
  }
  const all = [...payments, ...distributions];
  if (
    new Set(all.map((e) => e.id)).size !== all.length ||
    all.some((e) => e.confirmed && e.date > asOf) ||
    payments.some(
      (e) =>
        e.notice &&
        (!latest.has(e.notice) || !notices.some((n) => n.id === e.notice && n.issued <= e.date))
    ) ||
    (nav && nav.asOf > asOf)
  )
    throw Error('Invalid cash evidence');
  const confirmed = payments.filter((e) => e.confirmed);
  const sum = (items: { cents: number }[]) => items.reduce((n, e) => n + e.cents, 0);
  const paidCents = sum(confirmed);
  const remainingCents = commitmentCents - paidCents;
  const due = [...latest.values()].map((n) => {
    const paid = sum(confirmed.filter((e) => e.notice === n.id));
    if (paid > n.cents) throw Error('Notice overpayment');
    return { ...n, paidCents: paid, unpaidCents: n.cents - paid, reminderKey: fund + '@' + n.id };
  });
  const calledCents = due.reduce((n, d) => n + d.unpaidCents, 0);
  if (calledCents > remainingCents) throw Error('Calls exceed outstanding commitment');
  const open = due.filter((d) => d.unpaidCents > 0);
  const base = { currency: 'CNY', valued: asOf, quote: null };
  if (open.length > 63) throw Error('Too many open calls');
  const forecast = liquidity({
    asOf,
    base: 'CNY',
    holidays: [],
    positions: [
      {
        ...base,
        id: 'cash',
        kind: 'cash',
        available: asOf,
        cents: data.liquidCashCents,
        source: 'opening-cash'
      },
      ...open.map((d) => ({
        ...base,
        id: 'due-' + d.id,
        kind: 'due',
        available: d.due,
        cents: d.unpaidCents,
        source: d.source
      }))
    ]
  });
  return {
    fund,
    asOf,
    commitmentCents,
    paidCents,
    remainingCents,
    calledCents,
    uncalledCents: remainingCents - calledCents,
    due,
    distributedCents: sum(distributions.filter((e) => e.confirmed)),
    assumedDistributions: distributions.filter((e) => !e.confirmed),
    nav,
    navStatus: !nav
      ? 'missing'
      : Date.parse(asOf) - Date.parse(nav.asOf) > nav.maxAgeDays * 86400000
        ? 'stale'
        : 'current',
    forecast: forecast.windows,
    reminderCandidates: open.map((d) => ({ key: d.reminderKey, due: d.due, revision: d.revision })),
    deliveries: 0
  };
}

import { z } from 'zod';
import { cents, id, ref } from './budget.mts';
const day = z.iso.date();
const event = z.enum(['survivor', 'recovery', 'care']);
const cost = z
  .strictObject({
    id,
    event,
    kind: z.enum([
      'living',
      'mortgage',
      'lost-income',
      'care-cost',
      'caregiver-loss',
      'remaining-income'
    ]),
    from: day,
    through: day,
    settledOn: day.nullable(),
    monthlyCents: cents,
    source: ref,
    alreadyIncluded: z.enum(['goal', 'retirement']).nullable()
  })
  .refine((r) => r.from <= r.through && (!r.settledOn || r.kind === 'mortgage'));
const benefit = z
  .strictObject({
    id,
    event,
    from: day,
    through: day,
    kind: z.enum(['lump', 'monthly', 'reimbursement']),
    cents: cents.nullable(),
    evidence: ref.nullable()
  })
  .refine((b) => b.from <= b.through);
const request = z.strictObject({
  asOf: day,
  months: z.int().positive().max(600),
  currency: z.literal('CNY'),
  assets: z
    .array(
      z.strictObject({
        id,
        cents,
        available: day,
        source: ref,
        reserved: z.enum(['education', 'other']).nullable()
      })
    )
    .max(32),
  costs: z.array(cost).max(96),
  benefits: z.array(benefit).max(32)
});
export function protection(raw: unknown) {
  const { asOf, months, assets, costs, benefits } = request.parse(raw);
  for (const group of [assets, costs, benefits])
    if (new Set(group.map((r) => r.id)).size !== group.length) throw Error('Duplicate source');
  const [year, m, d] = asOf.split('-').map(Number);
  if (year < 100 || year > 9948) throw Error('Invalid projection dates');
  const dates = Array.from({ length: months }, (_, i) =>
    new Date(
      Date.UTC(year, m - 1 + i, Math.min(d, new Date(Date.UTC(year, m + i, 0)).getUTCDate()))
    )
      .toISOString()
      .slice(0, 10)
  );
  // Each branch is an alternative use of the same resources, never a sum of benefits.
  return event.options.map((kind) => {
    const items = costs.filter((r) => r.event === kind);
    const contracts = benefits.filter((b) => b.event === kind);
    const active = contracts.filter((b) => b.from <= asOf && b.through >= asOf);
    const pending = active.filter((b) => !b.evidence || b.cents === null);
    const usable = assets.filter((a) => !a.reserved && a.available <= asOf);
    const opening = usable.reduce((n, a) => n + a.cents, 0);
    let balance = opening;
    const timeline = dates.map((date, i) => {
      const current = items.filter(
        (r) =>
          !r.alreadyIncluded &&
          r.from <= date &&
          r.through >= date &&
          (!r.settledOn || r.settledOn > date)
      );
      const total = (type: z.infer<typeof cost>['kind']) =>
        current.filter((r) => r.kind === type).reduce((n, r) => n + r.monthlyCents, 0);
      const cash = active
        .filter(
          (b) =>
            b.evidence &&
            b.cents !== null &&
            b.through >= date &&
            (b.kind === 'monthly' || (b.kind === 'lump' && i === 0))
        )
        .reduce((n, b) => n + b.cents!, 0);
      const costs =
        total('living') +
        total('mortgage') +
        total('care-cost') +
        total('lost-income') +
        total('caregiver-loss');
      balance += cash + total('remaining-income') - costs;
      return {
        date,
        expensesAndLossCents: costs,
        remainingIncomeCents: total('remaining-income'),
        mortgageCents: total('mortgage'),
        lostIncomeCents: total('lost-income'),
        careCents: total('care-cost'),
        caregiverLossCents: total('caregiver-loss'),
        benefitCents: cash,
        balanceCents: balance
      };
    });
    const knownGapCents = Math.max(0, ...timeline.map((r) => -r.balanceCents));
    return {
      event: kind,
      usable,
      excludedAssets: assets.filter((a) => !usable.includes(a)),
      items,
      contracts,
      pending: pending.map((b) => b.id),
      reimbursementLimits: active.filter((b) => b.kind === 'reimbursement'),
      timeline,
      knownGapCents,
      gapCents: pending.length ? null : knownGapCents
    };
  });
}

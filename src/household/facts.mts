import { z } from 'zod';
import { digest } from '../portfolio-ledger/model.mts';

export const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/);
const cents = z.int().min(0).max(1e12);
const source = z.string().trim().min(1).max(120);
const day = z.iso.date();
const who = z.strictObject({ id, actor: id, source });
const balance = who.extend({ kind: z.enum(['cash', 'debt']), cents, due: day.nullable() });
const item = who.extend({
  kind: z.enum(['income', 'expense', 'transfer', 'principal', 'interest']),
  cents
});
const plan = item.extend({ start: day, end: day, basis: z.enum(['planned', 'scenario']) });
const payment = item.extend({ date: day, basis: z.literal('occurred'), planId: id.nullable() });
const objective = z.strictObject({
  id,
  targetCents: cents,
  actualCents: cents.nullable(),
  source,
  exceptionUntil: day.nullable()
});
const assumptions = z.strictObject({
  goalCents: cents,
  otherCents: cents,
  ruleCents: cents,
  ruleVersion: id,
  retirementGapCents: cents,
  stopAge: z.int().min(0).max(125).nullable(),
  familyHours: z.number().min(0).max(168).nullable(),
  source
});
export const facts = z
  .strictObject({
    from: day,
    asOf: day,
    valuationChange: z
      .strictObject({ cents: z.int().min(-1e12).max(1e12), source })
      .nullable()
      .default(null),
    currency: z.literal('CNY'),
    complete: z.boolean(),
    planVersion: id,
    reason: source,
    balances: z.array(balance).max(64),
    plans: z.array(plan).max(64),
    payments: z.array(payment).max(64),
    desiredSavingCents: cents.nullable(),
    assumptions: assumptions.nullable(),
    objectives: z.array(objective).max(24),
    uncovered: z.array(source).max(32)
  })
  .superRefine((v, ctx) => {
    const reject = (message: string) => ctx.addIssue({ code: 'custom', message });
    for (const group of [v.balances, v.plans, v.payments, v.objectives])
      if (new Set(group.map((r) => r.id)).size !== group.length) reject('Duplicate identifier');
    if (v.from > v.asOf) reject('Reversed coverage');
    if (v.plans.some((p) => p.start > p.end)) reject('Invalid period');
    if (v.balances.some((b) => (b.kind === 'debt' && !b.due) || (b.kind === 'cash' && b.due)))
      reject('Invalid maturity');
    for (const p of v.payments) {
      if (p.date > v.asOf || p.date < v.from) reject('Future payment');
      if (
        p.planId &&
        !v.plans.some(
          (r) =>
            r.id === p.planId &&
            r.actor === p.actor &&
            r.kind === p.kind &&
            r.basis === 'planned' &&
            r.start <= p.date &&
            p.date <= r.end
        )
      )
        reject('Unmatched plan reference');
    }
  });
export type Facts = z.infer<typeof facts>;
export const version = (input: Facts, parent: string | null) => digest({ input, parent });
const sum = (items: { cents: number }[]) => items.reduce((n, i) => n + i.cents, 0);
export function balances(input: Facts) {
  const total = (kind: string) => sum(input.balances.filter((i) => i.kind === kind));
  return {
    asOf: input.asOf,
    cashCents: total('cash'),
    debtCents: total('debt'),
    uncovered: input.uncovered
  };
}
export function monthView(input: Facts, month: string) {
  if (!/^\d{4}-(?:0[1-9]|1[0-2])$/.test(month) || month > input.asOf.slice(0, 7))
    throw Error('Invalid month');
  const plans = input.plans.filter(
    (p) => p.basis === 'planned' && p.start.slice(0, 7) <= month && p.end.slice(0, 7) >= month
  );
  const paid = input.payments.filter((p) => p.date.startsWith(month));
  const differences = plans.map((p) => {
    const matches = paid.filter((a) => a.planId === p.id);
    return { plan: p, actual: matches, deltaCents: matches.length ? sum(matches) - p.cents : null };
  });
  const unmatched = paid.filter((p) => p.planId === null);
  const missing = differences.filter((d) => !d.actual.length).map((d) => d.plan.id);
  const total = (kind: string) => sum(paid.filter((p) => p.kind === kind));
  const income = total('income'),
    expense = total('expense'),
    interest = total('interest'),
    principal = total('principal');
  const saving = income - expense - interest;
  const last = new Date(Date.parse(month + '-01'));
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  const complete =
    input.from <= month + '-01' &&
    input.complete &&
    !input.uncovered.length &&
    !missing.length &&
    last.toISOString().slice(0, 10) <= input.asOf;
  return {
    month,
    planVersion: input.planVersion,
    differences,
    unmatched,
    missing,
    complete,
    income,
    expense,
    interest,
    principal,
    internalTransfers: total('transfer'),
    knownSavingCents: saving,
    afterPrincipalCents: saving - principal,
    savingRate: complete && income > 0 ? saving / income : null,
    preferenceDifferenceCents:
      complete && input.desiredSavingCents !== null ? saving - input.desiredSavingCents : null
  };
}

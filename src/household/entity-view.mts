import { z } from 'zod';
import { roundRatio } from '../portfolio-ledger/model.mts';
import { id } from './facts.mts';

const cents = z.int().min(0).max(1_000_000_000_000);
const document = id.nullable();
export const ledger = z.strictObject({
  kind: z.literal('ledger'),
  id,
  asOf: z.iso.date(),
  currency: z.literal('CNY'),
  entities: z
    .array(z.strictObject({ id, kind: z.enum(['household', 'company', 'holding']) }))
    .min(1)
    .max(32),
  accounts: z
    .array(
      z.strictObject({ id, owner: id, openingCents: cents, restricted: z.boolean(), document })
    )
    .max(128),
  interests: z
    .array(
      z.strictObject({
        owner: id,
        entity: id,
        bps: z.int().positive().max(10000),
        carryingCents: cents,
        document
      })
    )
    .max(128),
  guarantees: z.array(z.strictObject({ id, owner: id, cents, document })).max(64),
  distributions: z
    .array(
      z.strictObject({
        id,
        from: id,
        to: id,
        date: z.iso.date(),
        cents: cents.positive(),
        receipt: document,
        confirmed: z.boolean()
      })
    )
    .max(64)
});
export type Ledger = z.infer<typeof ledger>;

// The input is a dated snapshot. Opening amounts exclude the transfers listed here.
// Keep legal book values, attributed cash and household liquidity separate.
export function entityView(input: Ledger) {
  const { entities, accounts, interests, distributions, guarantees } = input;
  const roots = entities.filter((e) => e.kind === 'household');
  const root = roots[0]?.id;
  const owners = new Set(entities.map((e) => e.id));
  const unique = (keys: string[]) => new Set(keys).size === keys.length;
  if (
    roots.length !== 1 ||
    owners.size !== entities.length ||
    [accounts, guarantees, distributions].some((list) => !unique(list.map((r) => r.id))) ||
    !unique(interests.map((e) => JSON.stringify([e.owner, e.entity]))) ||
    [...accounts, ...guarantees, ...interests].some((r) => !owners.has(r.owner)) ||
    interests.some((e) => !owners.has(e.entity))
  )
    throw Error('Invalid entity references');
  const issues = new Set<string>();
  if ([...interests, ...accounts, ...guarantees].some((r) => !r.document))
    issues.add('missing-document');
  const balances = new Map(accounts.map((a) => [a.id, { ...a, cents: a.openingCents }]));
  const receipts = new Set<string>();
  for (const r of distributions) {
    const from = balances.get(r.from),
      to = balances.get(r.to);
    if (!from || !to || from.owner === root || to.owner !== root || r.date > input.asOf)
      throw Error('Invalid distribution');
    if (!r.confirmed) continue;
    if (
      !r.receipt ||
      !from.document ||
      !to.document ||
      from.restricted ||
      receipts.has(r.receipt) ||
      from.cents < r.cents
    )
      throw Error('Unreconciled distribution');
    receipts.add(r.receipt);
    from.cents -= r.cents;
    to.cents += r.cents;
  }
  const legal = [...balances.values()];
  const available = legal.filter((a) => a.owner === root && !a.restricted && a.document);
  // Kahn order covers disconnected cycles too. One fixed denominator is exact
  // for every path in a DAG of this size, including shared subsidiaries.
  const degree = new Map<string, number>();
  for (const id of owners) {
    const edges = interests.filter((e) => e.entity === id);
    if (edges.reduce((sum, e) => sum + e.bps, 0) > 10000) issues.add('over-allocation');
    degree.set(id, edges.length);
  }
  const queue = [...owners].filter((k) => !degree.get(k));
  const scale = 10000n ** BigInt(owners.size);
  const weights = new Map([[root, scale]]);
  for (const id of queue) {
    for (const edge of interests.filter((e) => e.owner === id)) {
      const target = edge.entity;
      const portion = ((weights.get(id) ?? 0n) * BigInt(edge.bps)) / 10000n;
      weights.set(target, (weights.get(target) ?? 0n) + portion);
      degree.set(target, degree.get(target)! - 1);
      if (!degree.get(target)) queue.push(target);
    }
  }
  if (queue.length !== owners.size) issues.add('cycle');
  if (interests.some((e) => e.entity === root)) issues.add('household-as-investee');
  const attributed = legal
    .filter((a) => a.owner !== root)
    .map((a) => ({
      account: a.id,
      weighted: BigInt(a.cents) * (weights.get(a.owner) ?? 0n)
    }));
  return {
    asOf: input.asOf,
    currency: input.currency,
    entities,
    legal,
    interests,
    contingent: guarantees,
    distributions,
    review: [...issues],
    householdAvailableCents: legal.some((a) => a.owner === root && !a.document)
      ? null
      : available.reduce((sum, a) => sum + a.cents, 0),
    indirectCashCents: issues.size
      ? null
      : roundRatio(
          attributed.reduce((n, a) => n + a.weighted, 0n),
          scale
        ),
    attribution: issues.size
      ? []
      : attributed.map((r) => ({ account: r.account, cents: roundRatio(r.weighted, scale) }))
  };
}

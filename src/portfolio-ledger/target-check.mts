import { z } from 'zod';
import { createOwnerAllocationReader } from './allocation.mts';
import { roundRatio } from './model.mts';

const id = z.string().regex(/^[a-z][a-z0-9-]{0,47}$/);
const bps = z.int().min(0).max(10000);
const cents = z.int().min(0).max(100_000_000_000);
const scenario = z.strictObject({
  snapshot: z.strictObject({
    version: z.string().min(1),
    asOf: z.iso.date(),
    complete: z.boolean(),
    totalCents: cents.positive().nullable(),
    stale: z.boolean(),
    buckets: z
      .array(
        z.strictObject({
          id,
          actualBps: bps,
          currency: z.string().regex(/^[A-Z]{3}$/),
          classified: z.boolean()
        })
      )
      .min(1)
      .max(32)
  }),
  rules: z.strictObject({
    version: z.string().min(1),
    cashFloorCents: cents,
    limits: z.record(id, bps),
    earmarked: z.array(
      z.strictObject({ purpose: z.string().min(1), bucket: id, minimumCents: cents })
    )
  }),
  targets: z.record(id, bps)
});
export async function checkTargets(raw: unknown, now = Date.now()) {
  const input = scenario.parse(raw);
  const { snapshot: s, rules, targets } = input;
  const ids = new Set(s.buckets.map((b) => b.id));
  if (ids.size !== s.buckets.length) throw Error('Duplicate allocation bucket');
  const gaps: string[] = [];
  for (const b of s.buckets) {
    if (!b.classified) gaps.push('unclassified:' + b.id);
    if (b.currency !== 'CNY') gaps.push('unconverted:' + b.id);
    if (!Object.hasOwn(targets, b.id)) gaps.push('missing-target:' + b.id);
  }
  for (const k of [
    ...Object.keys(targets),
    ...Object.keys(rules.limits),
    ...rules.earmarked.map((e) => e.bucket),
    'cash'
  ])
    if (!ids.has(k)) gaps.push('unknown-bucket:' + k);
  const view = await createOwnerAllocationReader({
    authorize: () => 'owner',
    now: () => now,
    readSnapshot: () => ({
      schemaVersion: 'portfolio-allocation-snapshot@1',
      asOf: s.asOf,
      complete: s.complete,
      buckets: s.buckets.map(({ id, actualBps }) => ({ id, actualBps }))
    })
  })(null);
  if (s.stale || view.status === 'stale') gaps.push('stale');
  if ((view.status !== 'available' && view.status !== 'stale') || !s.totalCents || !s.complete)
    gaps.push('incomplete-denominator');
  const sum = Object.values(targets).reduce((a, b) => a + b, 0);
  const total = gaps.length ? null : s.totalCents;
  const amount = (points: number) =>
    total === null ? null : roundRatio(BigInt(total) * BigInt(points), 10000n);
  const rows = s.buckets.map((b) => {
    const target = targets[b.id] ?? null;
    const delta = target === null ? null : target - b.actualBps;
    const excess =
      target === null || !Object.hasOwn(rules.limits, b.id)
        ? null
        : Math.max(0, target - rules.limits[b.id]);
    const reserved = rules.earmarked.filter((e) => e.bucket === b.id);
    const minimum = Math.max(
      b.id === 'cash' ? rules.cashFloorCents : 0,
      reserved.reduce((n, r) => n + r.minimumCents, 0)
    );
    const targetCents = target === null ? null : amount(target);
    return {
      id: b.id,
      actualBps: b.actualBps,
      targetBps: target,
      deltaBps: delta,
      deltaCents: delta === null ? null : amount(delta),
      excessBps: excess,
      excessCents: excess === null ? null : amount(excess),
      targetCents,
      reserved,
      minimumCents: minimum,
      shortfallCents: targetCents === null ? null : Math.max(0, minimum - targetCents)
    };
  });
  const roundingCents =
    total === null ? null : rows.reduce((n, r) => n + r.targetCents!, 0) - amount(sum)!;
  const infeasible =
    sum !== 10000 || rows.some((r) => (r.excessBps ?? 0) > 0 || (r.shortfallCents ?? 0) > 0);
  return {
    input,
    gaps,
    targetSumBps: sum,
    rows,
    roundingCents,
    status: gaps.length
      ? 'incomplete'
      : infeasible
        ? 'infeasible'
        : roundingCents
          ? 'rounding'
          : 'feasible'
  };
}

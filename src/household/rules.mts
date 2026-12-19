import { z } from 'zod';
import {
  digest,
  portfolioLookThrough,
  roundRatio,
  type PortfolioVersion
} from '../portfolio-ledger/model.mts';
import { discipline } from '../schedule/watch-discipline.mts';
import { id } from './facts.mts';

const symbol = z.string().regex(/^[A-Z0-9][A-Z0-9_.:-]{0,63}$/);
export const rule = z
  .strictObject({
    kind: z.literal('rule'),
    id,
    account: id,
    source: id,
    origin: z.enum(['manual', 'migration']),
    from: z.iso.date(),
    through: z.iso.date(),
    active: z.boolean(),
    strength: z.enum(['hard', 'preference']),
    industry: symbol,
    bound: z.enum(['maximum', 'minimum']),
    unit: z.literal('bp'),
    limit: z.int().min(0).max(10000),
    maxAgeDays: z.int().min(0).max(366)
  })
  .refine(
    (r) =>
      r.from <= r.through &&
      r.industry !== 'UNKNOWN_INDUSTRY' &&
      (r.origin !== 'migration' || r.strength === 'preference')
  );
export type Rule = z.infer<typeof rule>;
export const plan = z.strictObject({
  account: id,
  snapshot: z.string().regex(/^portfolio:[a-f0-9]{64}$/),
  disclosures: z
    .array(
      z.strictObject({
        fundCode: z.string().regex(/^\d{6}$/),
        asOf: z.iso.date(),
        disclosedOn: z.iso.date(),
        sourceId: id,
        exposures: z
          .array(
            z.strictObject({
              assetId: symbol,
              industryId: symbol.nullable(),
              weightBps: z.int().positive().max(10000)
            })
          )
          .max(128)
      })
    )
    .max(128)
});
type Plan = z.infer<typeof plan>;

export function checkRules(
  input: Plan,
  snapshot: PortfolioVersion,
  versions: { version: string; value: Rule }[],
  date: string
) {
  const { account, disclosures } = input;
  const a = snapshot.input.accounts.find((a) => a.accountId === account);
  const asOf = snapshot.input.asOf;
  if (
    !a ||
    snapshot.versionId !== input.snapshot ||
    asOf > date ||
    disclosures.some((d) => !a.positions.some((p) => p.fundCode === d.fundCode))
  )
    throw Error('Wrong scope');
  const active = versions.filter(
    ({ value: r }) => r.account === account && r.active && r.from <= date && date <= r.through
  );
  const through = portfolioLookThrough(
    { ...snapshot.input, complete: a.complete, accounts: [a] },
    snapshot.versionId,
    disclosures,
    'industry'
  );
  const evidence = through.status === 'unavailable' ? [] : through.evidence;
  const weights = new Map<string, bigint>();
  const denominator = a.declaredTotalCents;
  let missing = !denominator || !a.complete || a.positions.some((p) => p.valueCents === null);
  let unknown = false;
  for (const p of a.positions) {
    if (!p.valueCents) continue;
    const selected = evidence.find((e) => e.fundCode === p.fundCode);
    const d = disclosures.find(
      (d) =>
        d.fundCode === p.fundCode &&
        d.disclosedOn === selected?.disclosedOn &&
        d.asOf === selected.asOf
    );
    if (!d || d.exposures.reduce((n, e) => n + e.weightBps, 0) !== 10000) {
      unknown = true;
      continue;
    }
    for (const e of d.exposures) {
      if (!e.industryId || e.industryId === 'UNKNOWN_INDUSTRY') {
        unknown = true;
        continue;
      }
      weights.set(
        e.industryId,
        (weights.get(e.industryId) ?? 0n) + BigInt(p.valueCents) * BigInt(e.weightBps)
      );
    }
  }
  if (through.status !== 'available') missing = true;
  const decisions = active.map(({ version, value: r }) => {
    const stale = Date.parse(date) - Date.parse(asOf) > 86400000 * r.maxAgeDays;
    const reason = missing
      ? 'missing-denominator'
      : unknown
        ? 'unclassified'
        : stale
          ? 'stale'
          : null;
    const amount = weights.get(r.industry) ?? 0n;
    const actual =
      reason || !denominator ? null : roundRatio(amount * 1000000n, BigInt(denominator)) / 1e8;
    const fact = discipline({
      rule: { version, source: r.source, kind: r.strength, limit: r.limit / 100, confirmed: true },
      snapshot: {
        version: input.snapshot,
        source: digest(evidence),
        unit: 'percent',
        actual,
        freshness: reason === 'missing-denominator' ? 'missing' : (reason ?? 'fresh')
      }
    });
    // The displayed percentage rounds to eight places. Test the exact ratio
    // so a holding just beyond a boundary cannot be rounded into compliance.
    const delta = amount - BigInt(denominator ?? 0) * BigInt(r.limit);
    const outside = r.bound === 'maximum' ? delta > 0n : delta < 0n;
    const status = reason
      ? 'review'
      : r.strength === 'preference'
        ? 'preference'
        : outside
          ? 'breach'
          : 'within';
    return {
      version,
      rule: r,
      status,
      reason,
      actualPercent: fact.actualPercent,
      differencePoints: fact.differencePoints,
      exactDifference: reason
        ? null
        : { numerator: delta.toString(), denominatorCents: denominator, unit: 'bp' },
      rankingPenalty: !reason && r.strength === 'preference' && outside ? 1 : 0
    };
  });
  const hard = active.filter(({ value }) => value.strength === 'hard');
  const conflicts = hard
    .filter(({ value: r }) => r.bound === 'minimum')
    .flatMap((min) =>
      hard
        .filter(
          ({ value: r }) =>
            r.bound === 'maximum' && r.industry === min.value.industry && r.limit < min.value.limit
        )
        .map((max) => [min.version, max.version])
    );
  const floors = new Map<string, number>();
  for (const { value: r } of hard)
    if (r.bound === 'minimum')
      floors.set(r.industry, Math.max(r.limit, floors.get(r.industry) ?? 0));
  if ([...floors.values()].reduce((a, b) => a + b, 0) > 10000)
    conflicts.push(hard.filter(({ value: r }) => r.bound === 'minimum').map((r) => r.version));
  return {
    date,
    account,
    asOf,
    snapshot: input.snapshot,
    evidence,
    decisions,
    conflicts,
    needsConfirmation:
      conflicts.length > 0 ||
      decisions.some(
        (d) => d.rule.strength === 'hard' && (d.status === 'breach' || d.status === 'review')
      ),
    rankingPenalty: decisions.reduce((n, d) => n + d.rankingPenalty, 0)
  };
}

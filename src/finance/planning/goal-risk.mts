import { z } from 'zod';
import { compareEtfSnapshots } from '../etf-compare.mts';
import { analyzePortfolioScenarios } from '../../portfolio-ledger/scenarios.mts';
import { identity, type FundKey } from '../../portfolio-ledger/interests.mts';
import type { PortfolioVersion } from '../../portfolio-ledger/model.mts';
import type { FundHolding } from '../../portfolio-ledger/portfolio-look-through.mts';
import { checkGoals } from './goals.mts';
import { id, cents, ref } from './budget.mts';
const day = z.iso.date();
const composition = z
  .strictObject({
    fundCode: z.string().regex(/^\d{6}$/),
    market: identity.shape.market,
    share: identity.shape.share,
    asOf: day,
    disclosed: day,
    source: ref,
    exposures: z
      .array(z.strictObject({ assetId: z.string(), weightBps: z.int().positive().max(10000) }))
      .max(128)
  })
  .refine((c) => c.asOf <= c.disclosed);
const input = z.strictObject({
  purpose: z.literal('long-term-goals'),
  version: z
    .string()
    .regex(/^portfolio:[a-f0-9]{64}$/)
    .nullable(),
  goals: z.unknown(),
  accounts: z
    .array(z.strictObject({ accountId: id, goal: id.nullable(), available: day.nullable() }))
    .max(128)
    .default([]),
  budgets: z
    .array(
      z.strictObject({ goal: id, cashPools: z.array(id), monthlyAdditionalCents: cents.nullable() })
    )
    .max(64)
    .default([]),
  compositions: z.array(composition).max(512).default([]),
  factors: z
    .array(z.object({ currency: z.string(), assetId: z.string() }).passthrough())
    .max(4096)
    .default([]),
  scenarios: z.array(z.unknown()).max(20).default([]),
  pair: z.tuple([z.string(), z.string()]).optional()
});
type Reader = (version: string) => Promise<PortfolioVersion & { identities: FundKey[] }>;
export async function goalRisk(raw: unknown, read: Reader) {
  const data = input.parse(raw);
  const goals = checkGoals(data.goals);
  if (!data.version) return { mode: 'goals-only', goals };
  const v = await read(data.version);
  if (v.versionId !== data.version || v.input.currency !== 'CNY')
    throw Error('Invalid holding scope');
  const { asOf, accounts } = v.input;
  const maps = new Map(data.accounts.map((a) => [a.accountId, a]));
  const budgets = new Set(data.budgets.map((b) => b.goal));
  const poolIds = data.budgets.flatMap((b) => b.cashPools);
  if (
    maps.size !== data.accounts.length ||
    budgets.size !== data.budgets.length ||
    new Set(poolIds).size !== poolIds.length ||
    data.accounts.some(
      (a) => !accounts.some((h) => h.accountId === a.accountId) || (a.goal && !budgets.has(a.goal))
    ) ||
    poolIds.some(
      (p) => !goals.input.funds.some((f) => f.id === p) || accounts.some((a) => a.accountId === p)
    )
  )
    throw Error('Ambiguous funding');
  const known = data.compositions.filter((c) => c.disclosed <= asOf);
  const disclosures = known.filter((c) => {
    const matches = v.identities.filter((f) => f.code === c.fundCode);
    return matches.length === 1 && matches[0].share === c.share && matches[0].market === c.market;
  });
  const unresolved = known.filter((c) => !disclosures.includes(c)).map((c) => c.fundCode);

  if (new Set(disclosures.map((c) => c.fundCode)).size !== disclosures.length)
    throw Error('Ambiguous disclosure');
  const foreign = data.factors.filter((f) => f.currency !== 'CNY');
  const eligible = data.factors.filter((f) => f.currency === 'CNY');
  function calculate(holdings: FundHolding[], complete: boolean) {
    if (!holdings.length) return null;
    const report = analyzePortfolioScenarios({
      statement: {
        schemaVersion: 'fund-valuation-statement@1',
        asOf,
        currency: 'CNY',
        holdings,
        declaredTotalCents: holdings.reduce((n, p) => n + p.valueCents, 0)
      },
      compositions: disclosures,
      riskFactors: eligible,
      scenarios: data.scenarios
    });
    if (complete) return report;
    // Statement-level percentages only cover the supplied, valued positions.
    return {
      ...report,
      totalValueCents: null,
      knownValueCents: report.totalValueCents,
      comparisons: report.comparisons.map((r) => ({
        ...r,
        status: r.contributions.length ? 'partial' : 'not-calculable',
        portfolioImpactCents: null,
        portfolioReturnBps: null,
        postScenarioTotalCents: null
      }))
    };
  }
  const merged = new Map<string, FundHolding>();
  const rows = accounts.map((a) => {
    const binding = maps.get(a.accountId);
    const missing: string[] = [];
    const holdings: FundHolding[] = [];
    for (const p of a.positions) {
      if (!p.navDate || p.valueCents === null) {
        missing.push(p.fundCode);
        continue;
      }
      if (!p.valueCents) continue;
      const row = {
        fundCode: p.fundCode,
        navDate: p.navDate,
        valueCents: p.valueCents,
        bucket: p.bucket
      };
      holdings.push(row);
      const prior = merged.get(p.fundCode);
      merged.set(
        p.fundCode,
        prior
          ? {
              ...row,
              valueCents: prior.valueCents + row.valueCents,
              navDate: prior.navDate < row.navDate ? prior.navDate : row.navDate
            }
          : row
      );
    }
    const complete = a.complete && missing.length === 0;
    return {
      accountId: a.accountId,
      goal: binding?.goal ?? null,
      available: binding?.available ?? null,
      frozen: !binding?.available,
      missing,
      complete,
      report: calculate(holdings, complete)
    };
  });
  const declared = v.input.complete && rows.every((r) => r.complete);
  const total = calculate([...merged.values()], declared);
  const targets = data.budgets.map((b) => {
    const commitment = goals.input.commitments.find((c) => c.id === b.goal && !c.inBudget);
    if (!commitment || commitment.due < asOf) throw Error('Unknown or past goal');
    const due = commitment.due;
    const cash = goals.input.funds
      .filter((f) => b.cashPools.includes(f.id) && f.kind === 'confirmed' && f.available <= due)
      .reduce((n, f) => n + f.cents, 0);
    const dedicated = rows.filter((r) => r.goal === b.goal);
    const usable = dedicated.filter((r) => r.available && r.available <= due);
    const gap = (amount: number) => Math.max(0, commitment.cents - cash - amount);
    const complete = usable.every((r) => r.complete);
    const baseline = complete
      ? gap(usable.reduce((n, r) => n + (r.report?.totalValueCents ?? 0), 0))
      : null;
    const scenarios = (total?.comparisons ?? []).map((s, i) => {
      const known =
        complete && usable.every((r) => !r.report || r.report.comparisons[i].status === 'complete');
      const post = known
        ? gap(
            usable.reduce((n, r) => n + (r.report?.comparisons[i].postScenarioTotalCents ?? 0), 0)
          )
        : null;
      const delay = (n: number) =>
        b.monthlyAdditionalCents ? Math.ceil(n / b.monthlyAdditionalCents) : n === 0 ? 0 : null;
      return {
        id: s.id,
        postGapCents: post,
        delayMonths: post === null ? null : delay(post),
        gapChangeCents: post === null || baseline === null ? null : post - baseline
      };
    });
    return {
      goal: b.goal,
      due,
      manualCashCents: cash,
      baselineGapCents: baseline,
      unavailable: dedicated.filter((r) => !usable.includes(r)).map((r) => r.accountId),
      scenarios
    };
  });
  const pair = data.pair;
  let comparison = null;
  if (
    pair &&
    pair.every((code) => disclosures.some((c) => c.fundCode === code) && merged.has(code))
  ) {
    const sides = pair.map((code) => {
      const c = disclosures.find((v) => v.fundCode === code);
      if (!c || !merged.has(code) || pair[0] === pair[1]) throw Error('Missing disclosed pair');
      return {
        schemaVersion: 'etf-snapshot@1',
        fundId: code,
        shareClassId: c.share,
        currency: 'CNY',
        asOf: c.asOf,
        holdings: {
          classification: 'underlying',
          coverage:
            c.exposures.reduce((n, e) => n + e.weightBps, 0) === 10000 ? 'complete' : 'partial',
          weights: c.exposures.map((e) => ({ id: e.assetId, bps: e.weightBps }))
        }
      };
    });
    comparison = compareEtfSnapshots(sides[0], sides[1], {
      start: new Date(Date.parse(asOf) - 86400000).toISOString().slice(0, 10),
      end: asOf
    }).holdings;
  }
  return {
    mode: 'long-term-sensitivity',
    asOf,
    version: v.versionId,
    goals,
    disclosures,
    unresolved,
    comparison,
    unconverted: foreign.map((r) => r.assetId),
    coverage: declared ? 'declared' : 'known-only',
    total,
    accounts: rows,
    targets
  };
}

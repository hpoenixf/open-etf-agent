import { balances, monthView, type Facts } from './facts.mts';
import type { PortfolioVersion } from '../portfolio-ledger/model.mts';

export function overview(input: Facts, versions: PortfolioVersion[]) {
  const accounts = new Set(input.balances.map((b) => b.id));
  const duplicates = new Set<string>();
  let securities = 0,
    cash = 0;
  let partial = !input.complete || input.uncovered.length > 0;
  const unique = [...new Map(versions.map((v) => [v.versionId, v])).values()];
  for (const v of unique) {
    if (v.input.asOf > input.asOf) throw Error('Future snapshot');
    if (!v.input.complete) partial = true;
    for (const a of v.input.accounts) {
      if (accounts.has(a.accountId)) duplicates.add(a.accountId);
      accounts.add(a.accountId);
      if (!a.complete) partial = true;
      for (const p of a.positions) {
        if (p.valueCents === null) partial = true;
        else if (p.bucket === 'cash') cash += p.valueCents;
        else securities += p.valueCents;
      }
    }
  }
  const totals = balances(input);
  if (!Number.isSafeInteger(securities + cash + totals.cashCents)) throw Error('Amount overflow');
  return {
    balances: totals,
    snapshots: unique.map((v) => ({ versionId: v.versionId, asOf: v.input.asOf })),
    overlap: [...duplicates],
    coverage: duplicates.size
      ? 'resolve-overlap'
      : !unique.length
        ? 'manual-only'
        : partial
          ? 'partial'
          : 'declared',
    knownSecuritiesCents: duplicates.size || !unique.length ? null : securities,
    knownPortfolioCashCents: duplicates.size || !unique.length ? null : cash,
    netCents:
      duplicates.size || !unique.length || partial
        ? null
        : totals.cashCents + cash + securities - totals.debtCents
  };
}
export function review(
  original: Facts,
  current: Facts,
  months: string[],
  valuationCents: number | null
) {
  const before = original.assumptions,
    after = current.assumptions;
  const period = months.map((m) => monthView(current, m));
  const confirmed =
    period.length > 0 &&
    period.every(
      (m) =>
        m.complete &&
        original.plans.some(
          (p) =>
            p.basis === 'planned' && p.start.slice(0, 7) <= m.month && p.end.slice(0, 7) >= m.month
        ) &&
        (m.differences.some((d) => d.actual.length) || m.unmatched.length > 0)
    );
  const changes =
    before && after
      ? {
          goalCents: after.goalCents - before.goalCents,
          otherCents: after.otherCents - before.otherCents,
          ruleCents: after.ruleCents - before.ruleCents,
          stopAge: [before.stopAge, after.stopAge],
          familyHours: [before.familyHours, after.familyHours],
          rules: [before.ruleVersion, after.ruleVersion],
          retirementGapCents: after.retirementGapCents - before.retirementGapCents
        }
      : null;
  const common = {
    originalPlan: original.planVersion,
    currentPlan: current.planVersion,
    changes,
    uncovered: current.uncovered,
    period
  };
  if (!confirmed) return { ...common, mode: months.length ? 'incomplete' : 'plans-only' };
  const actual = period.reduce((n, m) => n + m.knownSavingCents, 0);
  const planned = months.reduce(
    (n, m) =>
      n +
      original.plans
        .filter((p) => p.basis === 'planned' && p.start.slice(0, 7) <= m && p.end.slice(0, 7) >= m)
        .reduce(
          (v, p) =>
            v +
            (p.kind === 'income'
              ? p.cents
              : ['expense', 'interest'].includes(p.kind)
                ? -p.cents
                : 0),
          0
        ),
    0
  );
  const steps = changes
    ? [
        { factor: 'saving', cents: planned - actual },
        { factor: 'valuation', cents: valuationCents === null ? null : -valuationCents },
        { factor: 'goal', cents: changes.goalCents },
        { factor: 'assumptions', cents: changes.otherCents },
        { factor: 'rule', cents: changes.ruleCents }
      ]
    : [];
  const residual = changes
    ? changes.retirementGapCents - steps.reduce((n, s) => n + (s.cents ?? 0), 0)
    : null;
  return {
    ...common,
    mode: 'confirmed',
    actualSavingCents: actual,
    plannedSavingCents: planned,
    steps,
    unexplainedIncludingInteractionsCents: residual,
    objectives: current.objectives.map((o) => ({
      ...o,
      deltaCents: o.actualCents === null ? null : o.actualCents - o.targetCents,
      expired: o.exceptionUntil !== null && o.exceptionUntil < current.asOf
    }))
  };
}

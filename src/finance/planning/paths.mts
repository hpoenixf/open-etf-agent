import { z } from 'zod';
import { budget, plan, cents, ref, id } from './budget.mts';

const housing = z.strictObject({
  principalCents: cents.positive(),
  options: z
    .array(
      z.strictObject({
        work: ref.optional(),
        home: ref.optional(),
        retirement: ref.optional(),
        people: z.int().positive(),
        householdChanges: z
          .array(z.strictObject({ month: z.int().min(2).max(12), people: z.int().positive() }))
          .max(11)
          .default([]),
        budget: plan
      })
    )
    .min(2)
    .max(12)
});
export function compareHousing(raw: unknown) {
  const { principalCents, options } = housing.parse(raw);
  return options.map(({ budget: input, ...context }) => {
    if (input.asOf !== options[0].budget.asOf) throw Error('Different budget dates');
    const projection = budget(input);
    if (
      new Set(context.householdChanges.map((c) => c.month)).size !== context.householdChanges.length
    )
      throw Error('Conflicting household counts');
    let people = context.people;
    const schedule = projection.months.map((row, i) => {
      people = context.householdChanges.find((c) => c.month === i + 1)?.people ?? people;
      return { ...row, people };
    });
    const annualDrawCents = Math.max(
      0,
      input.assets.filter((a) => a.kind === 'liquid-cash').reduce((n, a) => n + a.cents, 0) -
        projection.months[11].balanceCents
    );
    return {
      context,
      projection,
      schedule,
      principalCents,
      annualDrawCents,
      firstYearRatio: annualDrawCents / principalCents
    };
  });
}

export const hours = z.number().min(0).max(168);
export function weeklyEffort(available: number | null, commitments: number[]) {
  const requested = commitments.reduce((n, h) => n + h, 0);
  return {
    requested,
    available,
    excess: available === null ? null : Math.max(0, requested - available)
  };
}
const career = z.strictObject({
  baseline: plan,
  availableHours: hours,
  minimumFamilyHours: hours,
  canMove: z.boolean(),
  paths: z
    .array(
      z.strictObject({
        name: id,
        budget: plan,
        confirmSchedule: z.boolean().default(false),
        relocates: z.boolean(),
        familyHours: hours,
        activities: z.array(z.strictObject({ name: id, hours })).max(32),
        familyAgreement: z.enum(['agreed', 'disputed', 'unknown']),
        support: z.array(ref),
        counterexamples: z.array(ref),
        unknowns: z.array(ref),
        exitCondition: ref,
        sustainable: z.enum(['unknown', 'temporary', 'confirmed'])
      })
    )
    .min(1)
    .max(24)
});
export function compareCareer(raw: unknown) {
  const { baseline, availableHours, minimumFamilyHours, canMove, paths } = career.parse(raw);
  const original = budget(baseline);
  return {
    original,
    availableHours,
    minimumFamilyHours,
    canMove,
    paths: paths.map(({ budget: input, ...details }) => {
      if (
        input.asOf !== baseline.asOf ||
        JSON.stringify(input.assets) !== JSON.stringify(baseline.assets) ||
        input.floor.cents !== baseline.floor.cents
      )
        throw Error('Different starting conditions');
      const projection = budget(input);
      let previous = 0;
      const differences = projection.months.map((m, i) => {
        const cumulativeCents = m.balanceCents - original.months[i].balanceCents;
        const deltaCents = cumulativeCents - previous;
        previous = cumulativeCents;
        return { date: m.date, month: i + 1, cumulativeCents, deltaCents };
      });
      const firstLoss = differences.findIndex((d) => d.cumulativeCents < 0);
      const recovery =
        firstLoss < 0
          ? null
          : (differences.find((d, i) => i > firstLoss && d.cumulativeCents >= 0)?.month ?? null);
      const constraints = {
        relocationConflict: !canMove && details.relocates,
        weeklyExcessHours: weeklyEffort(
          availableHours,
          details.activities.map((a) => a.hours)
        ).excess!,
        familyShortHours: Math.max(0, minimumFamilyHours - details.familyHours)
      };
      const confirmedSchedule = details.confirmSchedule
        ? differences.map(({ date, deltaCents }) => ({
            date,
            deltaCents,
            currency: 'CNY',
            basis: 'scenario'
          }))
        : null;
      return {
        details,
        projection,
        differences,
        confirmedSchedule,
        constraints,
        firstLossMonth: firstLoss < 0 ? null : firstLoss + 1,
        recoveryMonth: recovery,
        longTerm: 'not-projected'
      };
    })
  };
}

import { z } from 'zod';
import { cents, id, ref } from './budget.mts';

const goals = z.strictObject({
  funds: z
    .array(
      z.strictObject({
        id,
        cents,
        available: z.iso.date(),
        kind: z.enum(['confirmed', 'emergency', 'restricted']),
        source: ref
      })
    )
    .min(1)
    .max(128),
  commitments: z
    .array(
      z.strictObject({
        id,
        kind: z.enum(['education', 'care', 'lost-income', 'housing', 'retirement', 'other']),
        scope: z.enum(['shared', 'personal']),
        due: z.iso.date(),
        priority: z.int().min(1),
        cents,
        minimumCents: cents,
        source: ref,
        inBudget: z.boolean(),
        agreed: z.boolean(),
        familyHours: z.number().min(0).max(168).optional()
      })
    )
    .max(512),
  revisions: z
    .array(z.strictObject({ id, due: z.iso.date() }))
    .max(32)
    .default([])
});
// Only manually supplied amounts. No household lookup or inferred consent.
export function checkGoals(raw: unknown) {
  const input = goals.parse(raw);
  const { funds, commitments, revisions } = input;
  for (const rows of [funds, commitments])
    if (new Set(rows.map((r) => r.id)).size !== rows.length)
      throw Error('Duplicate funding or commitment');
  if (commitments.some((c) => c.minimumCents > c.cents)) throw Error('Minimum exceeds goal');
  const available = funds.filter((f) => f.kind === 'confirmed');
  function project(items: typeof commitments) {
    const active = items
      .filter((i) => !i.inBudget)
      .sort((a, b) => a.due.localeCompare(b.due) || a.priority - b.priority);
    let promised = 0,
      minimum = 0;
    const rows = [];
    for (const due of new Set(active.map((i) => i.due))) {
      const pool = available.filter((f) => f.available <= due).reduce((n, f) => n + f.cents, 0);
      const dated = active.filter((i) => i.due === due);
      for (const priority of new Set(dated.map((i) => i.priority))) {
        const group = dated.filter((i) => i.priority === priority);
        promised += group.reduce((n, i) => n + i.cents, 0);
        minimum += group.reduce((n, i) => n + i.minimumCents, 0);
        rows.push({
          due,
          priority,
          goals: group.map((i) => i.id),
          poolCents: pool,
          promisedCents: promised,
          shortfallCents: Math.max(0, promised - pool),
          minimumShortfallCents: Math.max(0, minimum - pool)
        });
      }
    }
    return { rows, firstGap: rows.find((r) => r.shortfallCents > 0) ?? null };
  }
  return {
    input,
    scope: 'manual-only',
    excluded: funds.filter((f) => f.kind !== 'confirmed'),
    disputed: commitments.filter((i) => !i.agreed),
    baseline: project(commitments),
    alternatives: revisions.map((change) => {
      if (!commitments.some((i) => i.id === change.id)) throw Error('Unknown commitment');
      return {
        change,
        projection: project(
          commitments.map((i) => (i.id === change.id ? { ...i, due: change.due } : i))
        )
      };
    })
  };
}

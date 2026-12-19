import { z } from 'zod';
import { tag } from './watch-calendar.mts';

// One integer tick is a millionth of a basis point. Reject finer input.
const percentage = z
  .number()
  .min(0)
  .max(100)
  .refine((v) => Math.round(v * 1e8) / 1e8 === v);
const snapshot = z.strictObject({
  version: tag,
  source: tag,
  unit: z.enum(['percent', 'bp']),
  actual: z.number().nonnegative().nullable(),
  freshness: z.enum(['fresh', 'stale', 'unclassified', 'missing'])
});
const rule = z.strictObject({
  version: tag,
  source: tag,
  kind: z.enum(['hard', 'preference']),
  confirmed: z.boolean(),
  limit: percentage
});
export const reviewComment = z.strictObject({
  explanation: z.string().min(1).max(2048),
  counterevidence: z.string().max(1024).optional()
});
export function discipline(input: unknown) {
  const data = z.strictObject({ rule, snapshot }).parse(input);
  const { rule: r, snapshot: s } = data;
  const scale = s.unit === 'bp' ? 1e6 : 1e8;
  const ticks = s.actual === null ? null : Math.round(s.actual * scale);
  if (ticks !== null && (!Number.isSafeInteger(ticks) || ticks / scale !== s.actual))
    throw Error('Unsupported precision');
  const actual = ticks === null ? null : ticks / 1e8;
  const available = s.freshness === 'fresh' && actual !== null && actual <= 100;
  const difference = available ? (ticks! - Math.round(r.limit * 1e8)) / 1e8 : null;
  const status =
    difference === null || !r.confirmed
      ? 'review'
      : r.kind === 'preference'
        ? 'preference'
        : difference > 0
          ? 'breach'
          : 'within';
  return { ...data, status, actualPercent: actual, differencePoints: difference };
}
export type Decision = ReturnType<typeof discipline>;
export function explainDiscipline(fact: Decision, model: unknown) {
  const parsed = reviewComment.safeParse(model);
  return {
    fact,
    explanation: parsed.success ? parsed.data.explanation : null,
    pendingEvidence: parsed.success ? (parsed.data.counterevidence ?? null) : null,
    review: parsed.success ? 'received' : model === 'timeout' ? 'timeout' : 'unverified'
  };
}
export function disciplineHistory(
  inputs: unknown[],
  approved: (from: Decision, to: Decision) => boolean
) {
  const versions: Decision[] = [];
  for (const input of inputs) {
    const next = discipline(input);
    const last = versions.at(-1);
    if (last) {
      for (const k of ['rule', 'snapshot'] as const) {
        if (
          versions.some(
            (v) =>
              v[k].version === next[k].version && JSON.stringify(v[k]) !== JSON.stringify(next[k])
          )
        )
          throw Error('Version reused');
      }
      if (!approved(structuredClone(last), structuredClone(next)))
        throw Error('Correction not authorized');
    }
    versions.push(next);
  }
  return versions;
}
export function disciplineViews(fact: Decision) {
  return {
    report: structuredClone(fact),
    reviewList: structuredClone(fact),
    reminderPreview: structuredClone(fact)
  };
}

import { createHash } from 'node:crypto';
export const windowSize = 80;
export function progressEvents<T extends { code: string; label: string }>(
  runId: string,
  rootId: string,
  steps: readonly T[],
  after?: string
) {
  const schemaVersion = 'run-progress@1' as const;
  const omitted = Math.max(0, steps.length - windowSize);
  // Trace sequence can restart at 1. Hash only the ordered, safe projection,
  // including its omitted prefix, so a changed prefix is a gap, not a match.
  const hash = createHash('sha256').update(JSON.stringify([schemaVersion, runId, rootId]));
  const events = [];
  for (const [index, step] of steps.entries()) {
    hash.update(JSON.stringify([step.code, step.label]));
    if (index >= omitted)
      events.push({
        position: index + 1,
        cursor: hash.copy().digest('hex'),
        code: step.code,
        label: step.label
      });
  }
  const seen = after === undefined ? -1 : events.findIndex((event) => event.cursor === after);
  return {
    schemaVersion,
    mode: after === undefined ? 'snapshot' : seen < 0 ? 'reset' : 'delta',
    cursor: events.at(-1)?.cursor ?? null,
    omitted,
    events: events.slice(seen + 1)
  };
}

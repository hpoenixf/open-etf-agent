import { z } from 'zod';
import { hash } from '../schedule-delivery/model.mts';
import { FOLLOW_UP_ID } from './follow-up-due.mts';
import {
  calendarSchema,
  observationSchema,
  instant,
  tag,
  disclosureWindow
} from './watch-calendar.mts';
import {
  discipline,
  disciplineViews,
  explainDiscipline,
  reviewComment,
  type Decision
} from './watch-discipline.mts';
import { watchJournal } from './watch-journal.mts';

export const followUp = z.object({
  id: z.string().regex(FOLLOW_UP_ID),
  revision: z.int().positive(),
  state: z.enum(['open', 'closed', 'revoked'])
});
const rule = z.strictObject({
  version: tag,
  enabled: z.boolean(),
  priority: z.int(),
  instrument: tag,
  unit: z.enum(['bp', 'percent', 'currency-per-share']),
  baseline: z.number().nonnegative(),
  threshold: z.number().nonnegative(),
  source: tag,
  kind: z.enum(['change', 'hard', 'preference'])
});
const candidate = z.strictObject({
  followUp,
  rule,
  calendar: calendarSchema,
  sample: observationSchema.nullable()
});
type Candidate = z.infer<typeof candidate>;
type RecordEntry =
  | {
      kind: 'reservation';
      event: string;
      period: string;
      at: string;
      limit: number;
      input: Candidate;
      fact: Decision | null;
    }
  | {
      kind: 'settlement';
      event: string;
      status: 'completed' | 'unknown';
      explanation: string | null;
      comment: ReturnType<typeof explainDiscipline> | null;
    };
type Host = {
  directory: string;
  owner: string;
  now: string;
  budget: number;
  authorize: (id: string, revision: number, ruleVersion: string) => boolean;
  review?: (item: Candidate, event: string) => Promise<unknown>;
};
const permitted = (host: Host, item: Candidate) =>
  item.rule.enabled &&
  item.followUp.state === 'open' &&
  host.authorize(item.followUp.id, item.followUp.revision, item.rule.version) === true;

function evaluate(item: Candidate, now: string) {
  const { rule: r, sample: s, calendar, followUp: f } = item;
  const window = disclosureWindow(calendar, now, s);
  if (s && s.instrument !== r.instrument) window.status = 'instrument-mismatch';
  const sector = calendar.metric === 'sector-weight';
  if (sector !== (r.kind !== 'change') || (sector && r.unit !== 'percent'))
    throw Error('Incompatible discipline');
  const fact = sector
    ? discipline({
        rule: {
          kind: r.kind,
          limit: r.threshold,
          version: r.version,
          confirmed: r.enabled,
          source: r.source
        },
        snapshot: {
          version: s?.version ?? 'missing',
          source: s?.source ?? 'missing',
          actual: s?.value ?? null,
          unit: s?.unit === 'bp' ? 'bp' : 'percent',
          freshness:
            window.status === 'fresh' && s?.unit !== 'currency-per-share'
              ? 'fresh'
              : window.status === 'stale'
                ? 'stale'
                : 'missing'
        }
      })
    : null;
  const event = hash([
    f.id,
    r.version,
    r.instrument,
    calendar.metric,
    s?.observedOn ?? null,
    s?.version ?? null,
    s?.unit ?? null,
    s?.value ?? null
  ]);
  let reason = window.status;
  if (window.status === 'fresh' && s && s.value !== null) {
    if (fact) reason = fact.status === 'breach' ? 'trigger' : fact.status;
    else if (s.unit !== r.unit) reason = 'unit-mismatch';
    else {
      const delta = Number(Math.abs(s.value - r.baseline).toFixed(10));
      reason = delta === 0 ? 'unchanged' : delta >= r.threshold ? 'trigger' : 'below-threshold';
    }
  }
  return { event, window, reason, fact, views: fact ? disciplineViews(fact) : null };
}

export function reviewHistory(directory: string, owner: string) {
  const entries = watchJournal<RecordEntry>(directory, 'review:' + tag.parse(owner)).read();
  return entries
    .filter((e) => e.kind === 'reservation')
    .map((r) => {
      const receipt = entries.find((e) => e.kind === 'settlement' && e.event === r.event);
      return {
        ...r,
        status: receipt?.kind === 'settlement' ? receipt.status : 'unknown',
        explanation: receipt?.kind === 'settlement' ? receipt.explanation : null,
        comment: receipt?.kind === 'settlement' ? receipt.comment : null
      };
    });
}
export async function reviewWatches(input: unknown, host: Host) {
  const now = instant.parse(host.now);
  const owner = tag.parse(host.owner);
  const limit = z.int().nonnegative().parse(host.budget);
  const journal = watchJournal<RecordEntry>(host.directory, 'review:' + owner);
  const candidates = z.array(candidate).parse(input);
  const results = [];
  for (const item of candidates.sort((a, b) => b.rule.priority - a.rule.priority)) {
    const evaluated = evaluate(item, now);
    const { event, fact } = evaluated;
    const period = now.slice(0, 10);
    const record = {
      ...evaluated,
      rule: item.rule,
      followUp: item.followUp.id,
      binding: item.followUp,
      evaluatedAt: now,
      input: item.sample,
      review: 'not-started',
      reserved: false,
      explanation: null as string | null,
      comment: null as ReturnType<typeof explainDiscipline> | null
    };
    results.push(record);
    if (!permitted(host, item)) {
      record.reason = 'disabled-or-revoked';
      continue;
    }
    if (evaluated.reason !== 'trigger') continue;
    const decision = journal.update<string>((entries) => {
      if (entries.some((e) => e.event === event)) {
        const settled = entries.find((e) => e.kind === 'settlement' && e.event === event);
        return {
          result:
            settled?.kind === 'settlement' && settled.status === 'completed'
              ? 'duplicate'
              : 'pending-reconciliation'
        };
      }
      if (!host.review) return { result: 'model-unavailable' };
      if (entries.filter((e) => e.kind === 'reservation' && e.period === period).length >= limit)
        return { result: 'budget-exhausted' };
      if (!permitted(host, item)) return { result: 'disabled-or-revoked' };
      return {
        append: { kind: 'reservation', event, period, at: now, limit, input: item, fact },
        result: 'reserved'
      };
    });
    if (decision !== 'reserved') {
      record.reason = decision;
      if (decision === 'pending-reconciliation') record.review = 'unknown';
      continue;
    }
    record.reserved = true;
    let status: 'completed' | 'unknown' = 'unknown';
    try {
      if (permitted(host, item)) {
        const answer = await host.review!(structuredClone(item), event);
        const parsed = reviewComment.safeParse(answer);
        if (parsed.success) {
          status = 'completed';
          record.explanation = parsed.data.explanation;
        }
        if (fact) record.comment = explainDiscipline(fact, answer);
      }
    } catch {
      if (fact) record.comment = explainDiscipline(fact, 'timeout');
    }
    record.review = status;
    journal.update(() => ({
      append: {
        kind: 'settlement',
        event,
        status,
        explanation: record.explanation,
        comment: record.comment
      },
      result: null
    }));
  }
  return results;
}

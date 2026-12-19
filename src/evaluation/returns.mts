import { z } from 'zod';
import { id, instant } from './judgments.mts';

const positive = z.number().positive();
const mark = z
  .strictObject({
    instrument: id,
    share: id.nullable(),
    currency: id.nullable(),
    unit: id,
    kind: z.enum(['close', 'nav']),
    observed: instant,
    published: instant,
    fetched: instant,
    version: id,
    price: positive,
    adjustment: z.enum(['raw', 'total-return']).nullable(),
    factor: positive.nullable()
  })
  .refine((m) => m.observed <= m.published && m.published <= m.fetched);
const action = z.strictObject({
  effective: instant,
  known: instant,
  version: id,
  cash: z.number().nonnegative(),
  ratio: positive
});
const interval = z.strictObject({ start: mark, end: mark, events: z.array(action) });
type Interval = z.infer<typeof interval>;

function returnsFor(data: Interval, asOf: string) {
  const { start: a, end: b, events } = data;
  if (a.observed >= b.observed) throw Error('Unordered marks');
  if ([a, b].some((m) => m.fetched > asOf) || events.some((e) => e.known > asOf))
    throw Error('Unavailable at cutoff');
  if (
    !a.share ||
    !a.currency ||
    !a.adjustment ||
    !a.factor ||
    !b.factor ||
    a.instrument !== b.instrument ||
    a.share !== b.share ||
    a.currency !== b.currency ||
    a.unit !== b.unit ||
    a.kind !== b.kind ||
    a.adjustment !== b.adjustment
  )
    return { data, status: 'incomparable', priceReturn: null, totalReturn: null };
  let units = 1,
    cash = 0;
  for (const e of events) {
    if (e.effective <= a.observed || e.effective > b.observed)
      throw Error('Event outside interval');
    cash += units * e.cash;
    units *= e.ratio;
  }
  if (events.some((e, i) => i > 0 && e.effective <= events[i - 1].effective))
    throw Error('Combine simultaneous events and order by effective time');
  const adjusted = a.adjustment === 'total-return';
  if (adjusted && events.length) throw Error('Adjusted factors already include distributions');
  if (!adjusted && (a.factor !== 1 || b.factor !== 1))
    throw Error('Raw prices require unit factors');
  return {
    data,
    status: 'ok',
    priceReturn: b.price / a.price - 1,
    totalReturn: adjusted
      ? (b.price * b.factor) / (a.price * a.factor) - 1
      : (units * b.price + cash) / a.price - 1
  };
}
const revision = z.strictObject({
  original: z.strictObject({ asOf: instant, data: interval }),
  revised: z.strictObject({ asOf: instant, data: interval }).optional()
});
export function revisionReplay(input: unknown) {
  const { original, revised } = revision.parse(input);
  const before = returnsFor(original.data, original.asOf);
  if (!revised) return { asOf: original.asOf, before };
  if (
    revised.asOf < original.asOf ||
    (['start', 'end'] as const).some((key) => {
      const a = original.data[key],
        b = revised.data[key];
      return (
        a.observed !== b.observed ||
        a.instrument !== b.instrument ||
        a.share !== b.share ||
        a.currency !== b.currency ||
        a.unit !== b.unit ||
        a.kind !== b.kind ||
        a.adjustment !== b.adjustment
      );
    })
  )
    throw Error('Different interval or basis');
  const after = returnsFor(revised.data, revised.asOf);
  return {
    asOf: original.asOf,
    before,
    revisedAt: revised.asOf,
    after,
    changed: (['start', 'end', 'events'] as const).filter(
      (k) => JSON.stringify(original.data[k]) !== JSON.stringify(revised.data[k])
    ),
    difference:
      before.totalReturn === null || after.totalReturn === null
        ? null
        : after.totalReturn - before.totalReturn
  };
}

const session = z.strictObject({
  at: instant,
  state: z.enum(['open', 'closed', 'halted', 'restricted', 'missing']),
  price: positive.optional(),
  benchmark: positive.optional(),
  distribution: z.number().nonnegative().optional()
});
const experiment = z.strictObject({
  asOf: instant,
  marketRule: id,
  calendarVersion: id,
  policy: z.enum(['defer', 'skip']),
  feeBps: z.number().min(0).max(10000),
  slippageBps: z.number().min(0).max(10000),
  sessions: z.array(session),
  cases: z.array(
    z.strictObject({ id, published: instant, recorded: instant, planned: instant, end: instant })
  )
});
export function executionReplay(input: unknown) {
  const plan = experiment.parse(input);
  const { sessions, cases, ...assumptions } = plan;
  if (sessions.some((s, i) => i > 0 && s.at <= sessions[i - 1].at))
    throw Error('Calendar must be strictly ordered');
  if (new Set(cases.map((c) => c.id)).size !== cases.length) throw Error('Duplicate case');
  const rows = cases.map((c) => {
    if (c.recorded < c.published || c.end <= c.planned) throw Error('Invalid case times');
    const delays: { at: string; reason: string }[] = [];
    const base = { ...c, delays };
    if (c.recorded > plan.asOf || c.end > plan.asOf) return { ...base, status: 'pending' };
    if (c.recorded >= c.end) return { ...base, status: 'late' };
    const end = sessions.find((s) => s.at === c.end);
    const window = sessions.filter((s) => s.at >= c.planned && s.at < c.end);
    if (window[0]?.at !== c.planned) return { ...base, status: 'missing' };
    for (const s of window) {
      const reason =
        s.at <= c.published
          ? 'not-yet-public'
          : s.at < c.recorded
            ? 'late'
            : s.state === 'open' && !s.price
              ? 'missing'
              : s.state;
      if (reason !== 'open') {
        delays.push({ at: s.at, reason });
        if (plan.policy === 'defer') continue;
        return {
          ...base,
          status: reason === 'missing' ? 'missing' : reason === 'late' ? 'late' : 'blocked'
        };
      }
      const actual = { ...base, start: s.at, delayMs: Date.parse(s.at) - Date.parse(c.planned) };
      if (!end || end.state === 'missing' || (end.state === 'open' && !end.price))
        return { ...actual, status: 'missing' };
      if (end.state !== 'open') return { ...actual, status: 'blocked', endReason: end.state };
      const between = sessions.filter((t) => t.at > s.at && t.at <= c.end);
      const cash = between.reduce((n, t) => n + (t.distribution ?? 0), 0);
      const priceReturn = end.price! / s.price! - 1;
      const totalReturn = (end.price! + cash) / s.price! - 1;
      const benchmark = s.benchmark && end.benchmark ? end.benchmark / s.benchmark - 1 : null;
      const fee = plan.feeBps / 10000,
        slippage = plan.slippageBps / 10000;
      const net = totalReturn - fee - slippage;
      return {
        ...actual,
        status: 'observable',
        priceReturn,
        totalReturn,
        fee,
        slippage,
        net,
        benchmark,
        netExcess: benchmark === null ? null : net - benchmark
      };
    }
    return { ...base, status: delays.some((d) => d.reason === 'missing') ? 'missing' : 'blocked' };
  });
  return {
    assumptions,
    rows,
    counts: Object.fromEntries(
      ['observable', 'blocked', 'pending', 'missing', 'late'].map((s) => [
        s,
        rows.filter((r) => r.status === s).length
      ])
    )
  };
}

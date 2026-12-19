import { z } from 'zod';

export const instant = z.iso.datetime({ precision: 0 });
export const id = z.string().trim().min(1);
const metric = z.strictObject({ instrument: id, share: id, indicator: id, unit: id, basis: id });
const question = z.strictObject({
  id,
  metric,
  baseline: z.number(),
  baselineRef: id,
  cutoff: instant,
  lock: instant,
  horizon: id,
  due: instant,
  event: z.literal('above-baseline'),
  disclosure: z
    .strictObject({ metric, periodEnd: instant, published: instant, value: z.number(), source: id })
    .optional()
});
const method = z
  .strictObject({
    key: id,
    alias: id,
    kind: z.enum(['human', 'rule', 'agent']),
    version: id,
    model: id.optional(),
    prompt: id.optional()
  })
  .refine((m) => m.kind !== 'agent' || (m.model && m.prompt));
const entry = z.strictObject({
  id,
  question: id,
  method: id,
  report: id,
  evidence: id,
  published: instant.nullable(),
  recorded: instant.nullable(),
  direction: z.enum(['above', 'not-above', 'abstain', 'withdraw']),
  confidence: z.union([z.number().min(0).max(1), z.enum(['low', 'medium', 'high'])]).optional(),
  replaces: id.optional()
});
const ledger = z.strictObject({
  asOf: instant,
  frozenAt: instant,
  minimum: z.int().positive(),
  high: z.number().positive().max(1),
  questions: z.array(question),
  methods: z.array(method),
  entries: z.array(entry)
});
type Question = z.infer<typeof question>;
type Entry = z.infer<typeof entry>;

function classify(q: Question, e: Entry, frozenAt: string) {
  if (!e.published || !e.recorded) return 'missing-time';
  if (e.recorded < e.published || e.published < q.cutoff) return 'invalid-time';
  if (q.disclosure && e.recorded >= q.disclosure.published) return 'known-result';
  if (e.recorded < frozenAt) return 'before-freeze';
  if (e.recorded > q.lock) return 'late';
  return 'eligible';
}

function outcome(q: Question, first: Entry | undefined, asOf: string) {
  if (!first) return 'absent';
  if (first.direction === 'abstain') return 'abstain';
  if (asOf < q.due) return 'pending';
  const d = q.disclosure;
  if (!d || d.published > asOf) return 'missing';
  if (d.periodEnd !== q.due || JSON.stringify(q.metric) !== JSON.stringify(d.metric))
    return 'incomparable';
  return (first.direction === 'above') === d.value > q.baseline ? 'supported' : 'unsupported';
}
type Row = {
  question: Question;
  first?: Entry;
  history: { entry: Entry; reason: string }[];
  status: ReturnType<typeof outcome>;
};
const scored = (r: Row) => r.status === 'supported' || r.status === 'unsupported';
function summarize(rows: Row[]) {
  const counts = Object.fromEntries(
    ['supported', 'unsupported', 'pending', 'missing', 'incomparable', 'abstain', 'absent'].map(
      (s) => [s, rows.filter((r) => r.status === s).length]
    )
  );
  const n = counts.supported + counts.unsupported;
  const probabilities = rows.filter((r) => scored(r) && typeof r.first?.confidence === 'number');
  const gap = probabilities.reduce(
    (v, r) => v + Number(r.first?.confidence) - Number(r.status === 'supported'),
    0
  );
  return {
    total: rows.length,
    counts,
    evaluable: n,
    coverage: rows.length ? n / rows.length : null,
    hitRate: n ? counts.supported / n : null,
    probabilityCount: probabilities.length,
    overestimatePoints: probabilities.length
      ? Number(((100 * gap) / probabilities.length).toFixed(8))
      : null
  };
}

export function judgments(input: unknown) {
  const log = ledger.parse(input);
  if (log.frozenAt > log.asOf) throw Error('Plan not yet frozen');
  const questions = new Map(log.questions.map((q) => [q.id, q]));
  const methods = new Map(
    log.methods.map((m) => [JSON.stringify([m.alias, m.kind, m.version, m.model, m.prompt]), m])
  );
  if (
    questions.size !== log.questions.length ||
    methods.size !== log.methods.length ||
    new Set(log.methods.map((m) => m.key)).size !== log.methods.length
  )
    throw Error('Use distinct question IDs and a distinct key per method version');
  for (const q of questions.values()) {
    if (
      q.cutoff > log.frozenAt ||
      log.frozenAt > q.lock ||
      q.lock >= q.due ||
      (q.disclosure && q.disclosure.published < q.disclosure.periodEnd)
    )
      throw Error('Invalid observation window');
    if (q.disclosure && q.disclosure.published > log.asOf) delete q.disclosure;
  }
  const seen = new Map<string, Entry>();
  for (const e of log.entries) {
    if (!questions.has(e.question) || !log.methods.some((m) => m.key === e.method))
      throw Error('Unknown question or method');
    if (seen.has(e.id)) {
      if (JSON.stringify(seen.get(e.id)) !== JSON.stringify(e)) throw Error('Conflicting import');
      continue;
    }
    if (e.replaces) {
      const old = seen.get(e.replaces);
      if (
        !old ||
        old.method !== e.method ||
        old.question !== e.question ||
        (old.recorded && e.recorded && old.recorded > e.recorded)
      )
        throw Error('Invalid correction');
    }
    seen.set(e.id, e);
  }
  const entries = [...seen.values()]
    .filter(
      (e) => (!e.recorded || e.recorded <= log.asOf) && (!e.published || e.published <= log.asOf)
    )
    .sort((a, b) => (a.recorded ?? '').localeCompare(b.recorded ?? ''));
  return [...new Set(log.questions.map((q) => q.horizon))].map((horizon) => {
    const cohort = log.questions.filter((q) => q.horizon === horizon);
    const groups = log.methods.map((method) => {
      const rows: Row[] = cohort.map((q) => {
        const history = entries
          .filter((e) => e.method === method.key && e.question === q.id)
          .map((entry) => ({ entry, reason: classify(q, entry, log.frozenAt) }));
        const first = history.find(
          (h) => h.reason === 'eligible' && !h.entry.replaces && h.entry.direction !== 'withdraw'
        )?.entry;
        return { question: q, history, first, status: outcome(q, first, log.asOf) };
      });
      const buckets = Object.groupBy(rows, (r) => {
        const c = r.first?.confidence;
        return typeof c === 'number'
          ? c >= log.high
            ? 'highProbability'
            : 'otherProbability'
          : (c ?? 'unspecified');
      });
      const calibration = Object.entries(buckets).map(([band, sample]) => {
        const stats = summarize(sample!);
        return {
          band,
          ...stats,
          smallSample: stats.evaluable < log.minimum,
          errors: sample!.filter((r) => r.status === 'unsupported').map((r) => r.question.id)
        };
      });
      return { method, rows, ...summarize(rows), calibration };
    });
    const pairs = groups.flatMap((left, i) =>
      groups.slice(i + 1).map((right) => {
        const matched = left.rows.map((r, j) => ({ id: r.question.id, a: r, b: right.rows[j] }));
        const both = matched.filter(({ a, b }) => scored(a) && scored(b));
        return {
          left: left.method.key,
          right: right.method.key,
          common: both.map((r) => r.id),
          leftSummary: summarize(both.map((r) => r.a)),
          rightSummary: summarize(both.map((r) => r.b)),
          leftOnly: matched.filter(({ a, b }) => scored(a) && !scored(b)).map((r) => r.id),
          rightOnly: matched.filter(({ a, b }) => !scored(a) && scored(b)).map((r) => r.id)
        };
      })
    );
    return {
      horizon,
      asOf: log.asOf,
      frozenAt: log.frozenAt,
      minimum: log.minimum,
      high: log.high,
      groups,
      pairs
    };
  });
}

// The retained pre-disclosure snapshot is independent of later evidence.
export function verifySnapshot(snapshot: unknown, replay: unknown) {
  const original = ledger.parse(snapshot),
    current = ledger.parse(replay);
  const plan = (l: typeof original) => ({
    frozenAt: l.frozenAt,
    high: l.high,
    minimum: l.minimum,
    methods: l.methods,
    questions: l.questions.map(({ disclosure, ...terms }) => terms)
  });
  if (
    original.asOf > current.asOf ||
    original.questions.some(
      (q) => q.disclosure || q.lock > original.asOf || q.due <= original.asOf
    ) ||
    original.entries.some((e) => e.recorded && e.recorded > original.asOf)
  )
    throw Error('Expected a locked pre-outcome snapshot');
  judgments(original);
  if (
    JSON.stringify(plan(original)) !== JSON.stringify(plan(current)) ||
    JSON.stringify(original.entries) !==
      JSON.stringify(current.entries.slice(0, original.entries.length))
  )
    throw Error('Frozen plan or history changed');
  const result = structuredClone(current);
  // A later import cannot claim an earlier timestamp to enter the locked cohort.
  if (
    result.entries
      .slice(original.entries.length)
      .some(
        (e) =>
          e.recorded &&
          e.recorded <= original.asOf &&
          !original.entries.some((old) => JSON.stringify(old) === JSON.stringify(e))
      )
  )
    throw Error('Backdated import');
  return judgments(result);
}

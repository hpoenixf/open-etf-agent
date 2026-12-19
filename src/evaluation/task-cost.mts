import { z } from 'zod';
import { responseCanonical } from '../human/response.mts';
import type { UsageTicket } from '../admission/request-usage.mts';

const label = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}$/);
const count = z.number().int().nonnegative();
const currency = z.string().regex(/^[A-Z]{3}$/);
const tokens = z.object({
  input: count.nullable(),
  output: count.nullable(),
  total: count.nullable()
});
const diagnostic = z.object({
  ordinal: count.positive(),
  protocol: z.enum(['responses', 'chat-completions', 'gemini']),
  normalized: tokens
});
export function ticketDiagnostic(ticket: UsageTicket) {
  const receipt = ticket.usageReceipt;
  if (ticket.state !== 'completed' || receipt?.kind !== 'reported') return null;
  return diagnostic.parse({
    ordinal: ticket.modelOrdinal,
    protocol: receipt.protocol,
    normalized: receipt
  });
}
const price = z.strictObject({
  version: label,
  currency,
  regularInput: count,
  cachedInput: count,
  output: count
});
const attempt = z.strictObject({
  ordinal: count.positive(),
  task: z.enum(['research', 'title', 'summary', 'memory-candidate']),
  provider: label,
  model: label,
  durationMs: count,
  kind: z.enum(['primary', 'retry', 'fallback']),
  outcome: z.enum(['completed', 'failed', 'timeout', 'unknown']),
  usage: diagnostic.nullable(),
  cachedInputTokens: count.nullable(),
  invoice: z.strictObject({ currency, micros: count }).nullable(),
  rates: price.nullable()
});
type Attempt = z.infer<typeof attempt>;
function safe(n: bigint) {
  if (n > BigInt(Number.MAX_SAFE_INTEGER)) throw Error('COST_RANGE');
  return Number(n);
}
const sum = (values: number[]) => safe(values.reduce((s, v) => s + BigInt(v), 0n));
function priceOf(row: Attempt) {
  const { usage, cachedInputTokens: cached, invoice, rates } = row;
  const { input, output } = usage?.normalized ?? { input: null, output: null };
  if (usage && usage.ordinal !== row.ordinal) throw Error('USAGE_MISMATCH');
  if (cached !== null && (input === null || cached > input)) throw Error('INVALID_CACHE_COUNT');
  if (invoice) return { source: 'billed' as const, ...invoice };
  if (
    !rates ||
    input === null ||
    output === null ||
    cached === null ||
    row.outcome === 'unknown' ||
    row.outcome === 'timeout'
  )
    return { source: 'unknown' as const, micros: null, currency: null };
  const micros = safe(
    BigInt(input - cached) * BigInt(rates.regularInput) +
      BigInt(cached) * BigInt(rates.cachedInput) +
      BigInt(output) * BigInt(rates.output)
  );
  return { source: 'estimated' as const, version: rates.version, micros, currency: rates.currency };
}
const run = z.strictObject({ runId: label, attempts: attempt.array().min(1).max(256) });
// The host joins an exact Run's physical attempts to its CLI diagnostics or
// admission receipts. Neither a logical retry count nor total tokens are fees.
export function taskCosts(raw: unknown) {
  const { runId, attempts } = run.parse(raw);
  const unique = new Map<number, Attempt>();
  for (const row of attempts) {
    const previous = unique.get(row.ordinal);
    if (previous && responseCanonical(previous) !== responseCanonical(row))
      throw Error('CONFLICTING_ATTEMPT');
    unique.set(row.ordinal, row);
  }
  const rows = [...unique.values()]
    .sort((a, b) => a.ordinal - b.ordinal)
    .map((row) => ({
      ordinal: row.ordinal,
      task: row.task,
      provider: row.provider,
      model: row.model,
      outcome: row.outcome,
      kind: row.kind,
      durationMs: row.durationMs,
      protocol: row.usage?.protocol ?? null,
      usage: row.usage?.normalized ?? null,
      cachedInputTokens: row.cachedInputTokens,
      charge: priceOf(row)
    }));
  const breakdown = (group: typeof rows) => {
    const currencies = [
      ...new Set(group.flatMap((r) => (r.charge.currency ? [r.charge.currency] : [])))
    ];
    const aggregate = (values: (number | null)[]) =>
      values.every((v) => v !== null) ? sum(values) : null;
    const byModel = new Map<string, typeof rows>();
    for (const item of group) {
      const key = JSON.stringify([item.provider, item.model, item.protocol]);
      const bucket = byModel.get(key) ?? [];
      bucket.push(item);
      byModel.set(key, bucket);
    }
    const models = [...byModel.values()].map((items) => {
      const { provider, model, protocol } = items[0];
      return {
        provider,
        model,
        protocol,
        requests: items.length,
        input: aggregate(items.map((r) => r.usage?.input ?? null)),
        output: aggregate(items.map((r) => r.usage?.output ?? null)),
        cachedInput: aggregate(items.map((r) => r.cachedInputTokens))
      };
    });
    return {
      models,
      requests: group.length,
      retries: group.filter((r) => r.kind === 'retry').length,
      fallbacks: group.filter((r) => r.kind === 'fallback').length,
      requestMs: sum(group.map((r) => r.durationMs)),
      unknown: group.filter((r) => r.charge.source === 'unknown').length,
      amounts: currencies.map((unit) => {
        const same = group.filter((r) => r.charge.currency === unit);
        const subtotal = (source: 'billed' | 'estimated') =>
          sum(same.flatMap((r) => (r.charge.source === source ? [r.charge.micros] : [])));
        return {
          currency: unit,
          billedMicros: subtotal('billed'),
          estimatedMicros: subtotal('estimated')
        };
      })
    };
  };
  return {
    runId,
    rows,
    ...breakdown(rows),
    tasks: [...new Set(rows.map((r) => r.task))].map((task) => ({
      task,
      ...breakdown(rows.filter((r) => r.task === task))
    }))
  };
}

const sha = z.string().regex(/^[a-f0-9]{64}$/);
const frozen = z.object({ caseId: label, promptSha256: sha, rubricSha256: sha });
const candidateSha = z.string().regex(/^[a-f0-9]{40}$/);
const result = frozen.extend({
  candidateSha,
  runId: label,
  expectedRequests: count.positive(),
  attempts: run.shape.attempts,
  elapsedMs: count,
  quality: z.strictObject({
    constraints: z.boolean().nullable(),
    evidence: z.boolean().nullable(),
    verdict: z.enum(['pass', 'fail', 'unknown'])
  })
});
const experiment = z.strictObject({
  evidence: z.enum(['synthetic', 'recorded']),
  currency,
  plan: z.object({ candidateSha, cases: frozen.array().length(10) }),
  baseline: result.array().length(10),
  candidate: result.array().length(10)
});
export function compareTaskCosts(raw: unknown) {
  const data = experiment.parse(raw);
  if (new Set(data.plan.cases.map((x) => x.caseId)).size !== 10) throw Error('DUPLICATE_CASE');
  const seen = new Set<string>();
  function summarize(batch: typeof data.baseline) {
    const rows = batch.map((entry, i) => {
      const { candidateSha, runId, attempts, expectedRequests, quality, elapsedMs, ...identity } =
        entry;
      if (
        candidateSha !== data.plan.candidateSha ||
        responseCanonical(identity) !== responseCanonical(data.plan.cases[i]) ||
        seen.has(runId)
      )
        throw Error('FROZEN_CASE_MISMATCH');
      seen.add(runId);
      const costs = taskCosts({ runId, attempts });
      const [unit] = costs.amounts;
      const micros =
        costs.requests !== expectedRequests ||
        costs.rows.some((row, index) => row.ordinal !== index + 1) ||
        costs.unknown ||
        costs.amounts.length !== 1 ||
        unit.currency !== data.currency
          ? null
          : sum([unit.billedMicros, unit.estimatedMicros]);
      return {
        caseId: identity.caseId,
        runId,
        elapsedMs,
        quality,
        micros,
        billed: costs.rows.every((r) => r.charge.source === 'billed'),
        amounts: costs.amounts
      };
    });
    return {
      rows,
      elapsedMs: sum(rows.map((r) => r.elapsedMs)),
      micros: rows.some((r) => r.micros === null) ? null : sum(rows.map((r) => r.micros!))
    };
  }
  const baseline = summarize(data.baseline),
    candidate = summarize(data.candidate);
  const qualityChecksPassed = [...baseline.rows, ...candidate.rows].every(
    (r) =>
      r.quality.constraints === true && r.quality.evidence === true && r.quality.verdict === 'pass'
  );
  const allBilled = [...baseline.rows, ...candidate.rows].every((r) => r.billed);
  const target =
    baseline.micros === null || baseline.micros === 0 || candidate.micros === null
      ? null
      : BigInt(candidate.micros) * 5n <= BigInt(baseline.micros) * 4n;
  return {
    candidateSha: data.plan.candidateSha,
    evidence: data.evidence,
    currency: data.currency,
    baseline,
    candidate,
    qualityChecksPassed,
    twentyPercentTarget: target,
    reportedBilledTarget:
      data.evidence === 'recorded' && allBilled && qualityChecksPassed && target === true,
    enableByDefault: false
  };
}

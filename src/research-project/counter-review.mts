import { z } from 'zod';
import { deliveryCanonical, deliverySha256 } from './delivery-parts.mts';

const id = z.string().trim().min(1);
const material = z.strictObject({
  source: id,
  line: z.int().positive(),
  quote: id,
  instrument: id,
  share: id,
  basis: id,
  effective: z.iso.date(),
  disclosed: z.iso.date(),
  feeBp: z.number().nonnegative().nullable(),
  corrects: id.optional()
});
const scope = z.strictObject({
  cutoff: z.iso.date(),
  claim: id,
  materials: z.array(material).min(1)
});
type Material = z.infer<typeof material>;
const reading = z.strictObject({
  findings: z.array(z.strictObject({ source: id, quote: id, condition: id })),
  cost: z.int().nonnegative()
});
type Reviewer = {
  name: string;
  limit: number;
  extract: (materials: Material[], signal: AbortSignal) => Promise<z.infer<typeof reading>>;
};
type Options = {
  enabled?: boolean;
  authorize: () => boolean;
  remaining: number;
  timeoutMs: number;
  reviewers: Reviewer[];
};
export async function counterReview(input: unknown, options: Options) {
  if (!options.enabled) return { status: 'disabled', cost: 0 };
  if (!options.authorize()) return { status: 'forbidden', cost: 0 };
  const { reviewers, remaining, timeoutMs } = options;
  if (
    !reviewers.length ||
    new Set(reviewers.map((r) => r.name)).size !== reviewers.length ||
    reviewers.some((r) => !Number.isSafeInteger(r.limit) || r.limit < 0) ||
    !Number.isSafeInteger(remaining) ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 60000
  )
    throw Error('Invalid review limits');
  if (reviewers.reduce((n, r) => n + r.limit, 0) > remaining) return { status: 'budget', cost: 0 };
  const packet = scope.parse(input);
  const docs = new Map(packet.materials.map((m) => [m.source, m]));
  const original = docs.get(packet.claim);
  if (
    !original ||
    original.feeBp === null ||
    docs.size !== packet.materials.length ||
    packet.materials.some((m) => m.disclosed > packet.cutoff)
  )
    throw Error('Invalid evidence scope');
  const frozen = deliverySha256(deliveryCanonical(packet));
  // No selected conclusion, earlier findings or other reviewers' outputs go into extraction.
  const reviews = await Promise.all(
    reviewers.map(async (reviewer) => {
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const deadline = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(Error('timeout'));
          }, timeoutMs);
        });
        const raw = reading.parse(
          await Promise.race([
            reviewer.extract(structuredClone(packet.materials), controller.signal),
            deadline
          ])
        );
        if (
          raw.cost > reviewer.limit ||
          raw.findings.some((f) => docs.get(f.source)?.quote !== f.quote)
        )
          throw Error('Invalid review receipt');
        return { name: reviewer.name, status: 'completed', raw };
      } catch {
        return {
          name: reviewer.name,
          status: controller.signal.aborted ? 'timeout' : 'unverified',
          raw: null
        };
      } finally {
        clearTimeout(timer);
      }
    })
  );
  if (!options.authorize()) return { status: 'forbidden', cost: null };
  const decisions = reviews.flatMap(
    (r) =>
      r.raw?.findings.map((f) => {
        const m = docs.get(f.source)!;
        const reason =
          m.share !== original.share ||
          m.instrument !== original.instrument ||
          m.basis !== original.basis ||
          m.effective !== original.effective
            ? 'different-scope'
            : m.feeBp === null
              ? 'insufficient'
              : m.corrects === original.source && m.disclosed > original.disclosed
                ? 'correction'
                : original.corrects === m.source && original.disclosed > m.disclosed
                  ? 'superseded'
                  : m.feeBp !== original.feeBp
                    ? 'conflict'
                    : 'consistent';
        const decision =
          reason === 'correction'
            ? 'adopt'
            : reason === 'different-scope' || reason === 'superseded'
              ? 'reject'
              : reason === 'consistent'
                ? 'retain'
                : 'pending';
        return { reviewer: r.name, ...f, line: m.line, reason, decision };
      }) ?? []
  );
  const incomplete = reviews.some((r) => !r.raw);
  return {
    status: incomplete
      ? 'incomplete'
      : decisions.some((d) => d.decision === 'pending')
        ? 'pending'
        : 'reviewed',
    frozen,
    packet,
    reviews,
    decisions,
    unchecked: reviews.filter((r) => !r.raw).map((r) => r.name),
    cost: incomplete ? null : reviews.reduce((n, r) => n + r.raw!.cost, 0)
  };
}

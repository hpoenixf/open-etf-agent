import { z } from 'zod';
import { deliveryCanonical, deliverySha256 } from './delivery-parts.mts';

const key = z.string().regex(/^[a-zA-Z0-9_.:-]{1,80}$/);
const fund = z.strictObject({ instrument: key, share: key });
const depth = z.enum(['deep', 'check', 'skip']);
const amount = z.int().min(0).max(1_000_000_000);
const planInput = z.strictObject({
  batch: key,
  method: key,
  authorization: key,
  holdings: z.array(fund),
  watch: z.array(fund),
  named: z.array(fund),
  edits: z.array(fund.extend({ depth })).default([]),
  deepLimit: z.int().min(0),
  budget: amount,
  // Fixed monetary units supplied by the caller, never estimated by a model.
  check: amount.nullable(),
  deep: amount.nullable(),
  maxPerCall: amount,
  concurrency: z.int().min(1).max(16)
});
type Fund = z.infer<typeof fund>;
const identity = (f: Fund) => JSON.stringify([f.instrument, f.share]);
export function previewBatch(input: unknown) {
  const request = planInput.parse(input);
  const unique = new Map<string, Fund>();
  const tags = new Map<string, string[]>();
  for (const origin of ['named', 'holdings', 'watch'] as const) {
    for (const f of request[origin]) {
      const k = identity(f);
      unique.set(k, f);
      const reasons = tags.get(k) ?? [];
      if (!reasons.includes(origin)) reasons.push(origin);
      tags.set(k, reasons);
    }
  }
  const edits = new Map(request.edits.map((e) => [identity(e), e.depth]));
  if (edits.size !== request.edits.length || [...edits.keys()].some((k) => !unique.has(k)))
    throw Error('Invalid edit');
  let deepCount = 0;
  const items = [...unique].map(([key, fund]) => {
    const origins = tags.get(key)!;
    const edit = edits.get(key);
    const requested = edit ?? 'deep';
    const displaced = requested === 'deep' && deepCount >= request.deepLimit;
    const depth = displaced ? 'check' : requested;
    if (depth === 'deep') deepCount++;
    return {
      fund,
      origins,
      depth,
      displaced,
      reason: displaced ? 'deep-limit' : edit ? 'user' : origins[0],
      estimate: depth === 'skip' ? 0 : request[depth]
    };
  });
  const active = items.filter((i) => i.depth !== 'skip');
  const estimated = active.some((i) => i.estimate === null)
    ? null
    : active.reduce((n, i) => n + i.estimate!, 0);
  const status = !active.length
    ? 'empty'
    : active.some((i) => i.displaced && edits.get(identity(i.fund)) === 'deep')
      ? 'revise-depth'
      : (estimated !== null && estimated > request.budget) ||
          active.some((i) => (i.estimate ?? 0) > request.maxPerCall) ||
          request.maxPerCall > request.budget
        ? 'revise-budget'
        : 'confirm';
  const plan = { request, items, estimated, status };
  return { ...plan, digest: deliverySha256(deliveryCanonical(plan)) };
}
export type BatchPlan = ReturnType<typeof previewBatch>;
export type BatchItem = BatchPlan['items'][number];

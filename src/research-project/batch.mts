import {
  existsSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  linkSync,
  unlinkSync,
  mkdirSync
} from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { progressEvents } from '../conversation/progress-events.mts';
import { modelOutcomeUnknown } from './recovery.mts';
import { previewBatch, type BatchItem, type BatchPlan } from './batch-plan.mts';

const cost = z.int().nonnegative();
const receipt = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('completed'),
    cost,
    result: z.string().min(1),
    evidence: z.array(z.string().min(1)).min(1)
  }),
  z.strictObject({
    status: z.literal('failed'),
    cost,
    retryable: z.boolean(),
    reason: z.string().min(1)
  }),
  z.strictObject({ status: z.literal('unknown'), cost: z.null() })
]);
type Receipt = z.infer<typeof receipt>;
const event = z.strictObject({
  digest: z.string(),
  index: z.int().nonnegative(),
  attempt: z.int().positive(),
  receipt: receipt.nullable()
});
type History = z.infer<typeof event>[];
type Options = {
  directory: string;
  input: unknown;
  confirmation: string;
  authorize: (grant: string) => boolean;
  execute: (item: BatchItem, limit: number, signal?: AbortSignal) => Promise<Receipt>;
  signal?: AbortSignal;
  onProgress?: (page: ReturnType<typeof progressEvents>) => void;
};

// Publish fully written immutable records. Competing writers never overwrite a reservation.
function publish(directory: string, name: string, value: unknown) {
  const tmp = join(directory, randomUUID());
  writeFileSync(tmp, JSON.stringify(value), { flag: 'wx', mode: 0o600, flush: true });
  try {
    linkSync(tmp, join(directory, name));
  } finally {
    unlinkSync(tmp);
  }
}
function load(directory: string, plan: BatchPlan) {
  const events: History = [];
  for (;;) {
    let raw: string;
    try {
      raw = readFileSync(join(directory, events.length + '.json'), 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') break;
      throw e;
    }
    const next = event.parse(JSON.parse(raw));
    const prior = events.findLast((e) => e.index === next.index);
    if (
      next.digest !== plan.digest ||
      !plan.items[next.index] ||
      plan.items[next.index].depth === 'skip' ||
      (next.receipt
        ? !prior || prior.receipt !== null || prior.attempt !== next.attempt
        : next.attempt !== (prior?.attempt ?? 0) + 1 ||
          (prior && !(prior.receipt?.status === 'failed' && prior.receipt.retryable)))
    )
      throw Error('Invalid batch checkpoint');
    events.push(next);
  }
  if (
    readdirSync(directory).some(
      (name) =>
        /^\d+\.json$/.test(name) &&
        Number.parseInt(name) > events.length &&
        !existsSync(join(directory, events.length + '.json'))
    )
  )
    throw Error('Missing batch checkpoint');
  return events;
}
function page(plan: BatchPlan, events: History, after?: string) {
  return progressEvents(
    plan.digest,
    plan.request.batch,
    events.map((e) => ({
      code: e.receipt?.status ?? 'started',
      label: 'Item ' + (e.index + 1) + ' · attempt ' + e.attempt
    })),
    after
  );
}
function summary(plan: BatchPlan, events: History, after?: string) {
  const rows = plan.items.map((item, index) => {
    const attempts = events.filter((e) => e.index === index);
    const last = attempts.at(-1);
    const unknown =
      last &&
      modelOutcomeUnknown({
        phase: last.receipt ? 'settled' : 'model-reserved',
        gatewayOutcome: last.receipt?.status
      });
    const status =
      item.depth === 'skip' ? 'skipped' : unknown ? 'unknown' : (last?.receipt?.status ?? 'queued');
    return {
      item,
      status,
      attempts,
      actual: !last || unknown ? null : attempts.reduce((n, e) => n + (e.receipt?.cost ?? 0), 0)
    };
  });
  const completed = rows.filter((r) => r.status === 'completed').length;
  const planned = rows.filter((r) => r.status !== 'skipped');
  return {
    plan,
    rows,
    completed,
    total: planned.length,
    portfolio:
      completed && completed === planned.length && planned.length === rows.length
        ? 'available'
        : 'paused',
    actual: planned.some((r) => r.actual === null)
      ? null
      : planned.reduce((n, r) => n + r.actual!, 0),
    progress: page(plan, events, after)
  };
}
export function readBatch(directory: string, authorize: Options['authorize'], after?: string) {
  const frozen = JSON.parse(readFileSync(join(directory, 'plan.json'), 'utf8'));
  const plan = previewBatch(frozen.request);
  if (plan.digest !== frozen.digest || !authorize(plan.request.authorization))
    throw Error('Unavailable batch');
  return {
    ...summary(plan, load(directory, plan), after),
    cancelled: existsSync(join(directory, 'cancelled'))
  };
}
export async function runBatch(options: Options) {
  const { input, confirmation, authorize, directory, signal, execute } = options;
  const plan = previewBatch(input);
  const { authorization, concurrency, budget, maxPerCall } = plan.request;
  if (plan.status !== 'confirm' || plan.digest !== confirmation || !authorize(authorization))
    throw Error('Reconfirm plan');

  mkdirSync(directory, { recursive: true, mode: 0o700 });
  try {
    publish(directory, 'plan.json', plan);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    if (readBatch(directory, authorize).plan.digest !== plan.digest)
      throw Error('Different frozen batch');
  }
  const events = load(directory, plan);
  const cancelled = () => existsSync(join(directory, 'cancelled'));
  const cancel = () => {
    if (!cancelled())
      try {
        publish(directory, 'cancelled', plan.digest);
      } catch (error) {
        if (!cancelled()) throw error;
      }
  };
  if (signal?.aborted) cancel();
  if (cancelled()) return { cancelled: true, ...summary(plan, events) };
  // A simultaneous caller must not exceed the original concurrency window.
  const reserved = events.filter((e) => !e.receipt).length - events.filter((e) => e.receipt).length;
  const queue = plan.items.flatMap((item, index) => {
    const last = events.findLast((e) => e.index === index);
    return item.depth !== 'skip' &&
      (!last || (last.receipt?.status === 'failed' && last.receipt.retryable))
      ? [{ item, index, attempt: (last?.attempt ?? 0) + 1 }]
      : [];
  });
  let competing = false;
  const record = (entry: History[number]) => {
    for (;;) {
      try {
        publish(directory, events.length + '.json', entry);
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        // Another caller made progress. Never dispatch from a stale budget or queue.
        const latest = load(directory, plan);
        events.push(...latest.slice(events.length));
        competing = true;
        if (!entry.receipt) return false;
      }
    }
    events.push(entry);
    options.onProgress?.(page(plan, events));
    return true;
  };
  // Count each attempt once. Unsettled work retains its entire reservation.
  let spent = events.reduce(
    (n, e) => n + (e.receipt ? (e.receipt.cost ?? maxPerCall) - maxPerCall : maxPerCall),
    0
  );
  const worker = async () => {
    while (
      !competing &&
      queue.length &&
      !cancelled() &&
      !signal?.aborted &&
      authorize(authorization) &&
      spent + maxPerCall <= budget
    ) {
      const { item, index, attempt } = queue.shift()!;
      const base = { index, attempt, digest: plan.digest };
      spent += maxPerCall;
      if (!record({ ...base, receipt: null })) break;
      if (signal?.aborted || cancelled() || !authorize(authorization)) {
        record({
          ...base,
          receipt: { status: 'failed', reason: 'not-dispatched', retryable: true, cost: 0 }
        });
        break;
      }
      let result: Receipt;
      try {
        result = receipt.parse(await execute(structuredClone(item), maxPerCall, signal));
      } catch {
        result = { status: 'unknown', cost: null };
      }
      record({ ...base, receipt: result });
      spent += (result.cost ?? maxPerCall) - maxPerCall;
    }
  };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    await Promise.all(Array.from({ length: Math.max(0, concurrency - reserved) }, worker));
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
  if (!authorize(authorization)) throw Error('Unavailable batch');
  return readBatch(directory, authorize);
}

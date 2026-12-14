import { run } from '../composition/runtime.mts';
import type { Input } from './prepare.mts';

// One selected original Run. Session/Runtime owns the only execution lease.
// These observations are not another persisted job lifecycle.
export async function workRun(options: Input) {
  const { store, runId } = options?.durable ?? {};
  if (typeof store?.inspect !== 'function' || typeof runId !== 'string')
    throw Object.assign(new Error('WORKER_RUN_REQUIRED'), { code: 'WORKER_RUN_REQUIRED' });
  const inspect = (store.inspectAsync ?? store.inspect).bind(store);
  const admitted = await inspect(runId);
  if (admitted.parentRunId !== null || admitted.rootId !== runId)
    throw Object.assign(new Error('WORKER_ROOT_REQUIRED'), { code: 'WORKER_ROOT_REQUIRED' });
  let outcome;
  try {
    outcome = await run({
      ...options,
      hostSignal: options.hostSignal ?? new AbortController().signal
    });
  } catch (error) {
    if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'LEASE_BUSY')
      throw error;
    return { workerStatus: 'busy', run: await inspect(runId) } as const;
  }
  const { run: original, publication } = store.inspectWorkerCompletionAsync
    ? await store.inspectWorkerCompletionAsync(runId, Boolean(options.publication))
    : {
        run: store.inspect(runId),
        publication: options.publication ? (store.publication(runId)?.receipt ?? null) : null
      };
  // The shared driver also serves admission and schedule requests, but only
  // execution observations may carry a response, interruption or cleanup.
  const status = 'status' in outcome ? outcome.status : undefined;
  return {
    workerStatus:
      original.status !== 'active'
        ? 'settled'
        : status === 'awaiting-response'
          ? 'awaiting-response'
          : status === 'interrupted'
            ? 'interrupted'
            : 'unresolved',
    run: original,
    publication,
    observationCode: 'code' in outcome ? outcome.code : undefined,
    ...(status === 'awaiting-response' && 'questionId' in outcome
      ? { questionId: outcome.questionId, deadlineAt: outcome.deadlineAt }
      : {}),
    ...('cleanup' in outcome && outcome.cleanup ? { cleanup: outcome.cleanup } : {}),
    ...('interruption' in outcome && outcome.interruption
      ? { interruption: outcome.interruption }
      : {})
  } as const;
}

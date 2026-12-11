import { run } from './runtime.mjs';

// One selected original Run. Session/Runtime owns the only execution lease.
// These observations are not another persisted job lifecycle.
export async function workRun(options) {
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
    if (error.code !== 'LEASE_BUSY') throw error;
    return { workerStatus: 'busy', run: await inspect(runId) };
  }
  const { run: original, publication } = store.inspectWorkerCompletionAsync
    ? await store.inspectWorkerCompletionAsync(runId, Boolean(options.publication))
    : {
        run: store.inspect(runId),
        publication: options.publication ? (store.publication(runId)?.receipt ?? null) : null
      };
  return {
    workerStatus:
      original.status !== 'active'
        ? 'settled'
        : outcome.status === 'awaiting-response'
          ? 'awaiting-response'
          : outcome.status === 'interrupted'
            ? 'interrupted'
            : 'unresolved',
    run: original,
    publication,
    observationCode: outcome.code,
    ...(outcome.status === 'awaiting-response'
      ? { questionId: outcome.questionId, deadlineAt: outcome.deadlineAt }
      : {}),
    ...(outcome.cleanup ? { cleanup: outcome.cleanup } : {}),
    ...(outcome.interruption ? { interruption: outcome.interruption } : {})
  };
}

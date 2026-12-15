import type { Call, Claim, Result, SessionPort } from './contracts.mts';

type Mode = 'postgres' | 'local';
type Reader = Pick<SessionPort, 'confirmResponse' | 'confirmResponseAsync'>;
type History = Pick<SessionPort, 'responseHistory' | 'responseHistoryAsync' | 'responseStatus'>;
type Writer = Pick<
  Claim,
  'askResponse' | 'askResponseAsync' | 'adoptResponse' | 'adoptResponseAsync'
>;

const unavailable = () =>
  Object.assign(new Error('ASYNC_CHECKPOINT_UNAVAILABLE'), {
    code: 'ASYNC_CHECKPOINT_UNAVAILABLE'
  });

// Completed runs only need the original proof, never write or history authority.
export function bindResponseReader(store: Reader, runId: string, mode: Mode) {
  const confirm = mode === 'postgres' ? store.confirmResponseAsync : store.confirmResponse;
  if (mode === 'postgres' && typeof confirm !== 'function') throw unavailable();
  return {
    confirm: (call: Call, result: Result) => confirm.call(store, runId, call, result)
  };
}

function bindQuestionLimit(store: History, runId: string, mode: Mode, multi: boolean) {
  if (mode === 'postgres') {
    const history = store.responseHistoryAsync;
    if (typeof history !== 'function') throw unavailable();
    return async (limit: number) => (await history.call(store, runId)).length >= limit;
  }
  if (multi) {
    const history = store.responseHistory;
    return (limit: number) => history.call(store, runId).length >= limit;
  }
  // The single-question local fixture has a status lookup, not a history requirement.
  const status = store.responseStatus;
  return () => Boolean(status.call(store, runId));
}

// Bind the current writer only for this claim. A resume obtains a fresh writer
// and consults the same Session, without caching a reply or its acceptance.
export function bindResponseEffects(
  store: Reader & History,
  runId: string,
  mode: Mode,
  claim: Writer,
  multi: boolean
) {
  const reader = bindResponseReader(store, runId, mode);
  const native = mode === 'postgres';
  const ask = native ? claim.askResponseAsync : claim.askResponse;
  const adopt = native ? claim.adoptResponseAsync : claim.adoptResponse;
  if (native && (typeof ask !== 'function' || typeof adopt !== 'function')) throw unavailable();
  return {
    reader,
    atLimit: bindQuestionLimit(store, runId, mode, multi),
    ask: ask.bind(claim),
    adopt: adopt.bind(claim)
  };
}

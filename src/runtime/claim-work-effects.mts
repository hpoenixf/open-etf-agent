import type { Claim, SessionPort, State } from './contracts.mts';

type Awaitable<T> = T | Promise<T>;
type Debit = 'metered' | 'unmetered';
type WorkClaim = Pick<
  Claim,
  | 'read'
  | 'readAsync'
  | 'reserve'
  | 'reserveAsync'
  | 'dispatchUnmeteredTool'
  | 'dispatchUnmeteredToolAsync'
  | 'rejectProposalGroup'
  | 'rejectProposalGroupAsync'
>;

export type ClaimWorkEffects = Readonly<{
  read(): Awaitable<ReturnType<Claim['read']>>;
  rejectToolGroup(state: State): Awaitable<ReturnType<Claim['rejectProposalGroup']>>;
  persistToolDispatch(state: State, debit: Debit): unknown;
}>;

const unavailable = () =>
  Object.assign(new Error('ASYNC_CHECKPOINT_UNAVAILABLE'), {
    code: 'ASYNC_CHECKPOINT_UNAVAILABLE'
  });

// Resolve normal fenced reads and the journal write preceding each tool
// effect once. Do not choose a second writer when a native method is absent.
export function bindClaimWorkEffects(
  claim: WorkClaim,
  mode: 'postgres' | 'local',
  needsUnmetered: boolean
): ClaimWorkEffects {
  const native = mode === 'postgres';
  const read: ClaimWorkEffects['read'] = native ? claim.readAsync : claim.read;
  const reserve: (kind: 'tool', state: State) => Awaitable<ReturnType<Claim['reserve']>> = native
    ? claim.reserveAsync
    : claim.reserve;
  const reject: ClaimWorkEffects['rejectToolGroup'] = native
    ? claim.rejectProposalGroupAsync
    : claim.rejectProposalGroup;
  const persistUnmetered = native ? claim.dispatchUnmeteredToolAsync : claim.dispatchUnmeteredTool;
  if (
    native &&
    ([read, reserve, reject].some((operation) => typeof operation !== 'function') ||
      (needsUnmetered && typeof persistUnmetered !== 'function'))
  )
    throw unavailable();

  return {
    read: () => read.call(claim),
    rejectToolGroup: (state) => reject.call(claim, state),
    persistToolDispatch(state, debit) {
      if (debit === 'metered') return reserve.call(claim, 'tool', state);
      if (typeof persistUnmetered !== 'function') throw unavailable();
      return persistUnmetered.call(claim, state);
    }
  };
}

// Only a root with an operator cancellation path needs this writer. A child
// signal must not gain the authority to cancel its parent. Keep local cancel
// synchronous so reservation proof still precedes its abort observation.
export function bindRootCancellation(
  store: Pick<SessionPort, 'cancel' | 'cancelAsync'>,
  runId: string,
  mode: 'postgres' | 'local'
) {
  if (mode === 'postgres') {
    const cancel = store.cancelAsync;
    if (typeof cancel !== 'function') throw unavailable();
    return { mode, cancel: () => cancel.call(store, runId) } as const;
  }
  const cancel = store.cancel;
  return { mode, cancel: () => cancel.call(store, runId) } as const;
}

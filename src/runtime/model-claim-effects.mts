import type { Claim, State } from './contracts.mts';

type Awaitable<T> = T | Promise<T>;
type Mode = 'postgres' | 'local';

export type ModelClaimEffects = Readonly<{
  reserveModel(state: State): Awaitable<ReturnType<Claim['reserve']>>;
  checkpoint(state: State): Awaitable<ReturnType<Claim['checkpoint']>>;
  finish(state: State): Awaitable<ReturnType<Claim['finish']>>;
  confirmFinish?(state: State): Awaitable<ReturnType<Claim['confirmTerminalFinish']>>;
  release(): Awaitable<boolean>;
  readonly finishClearsLease: boolean;
}>;

// The claim is already bound to the original owner and fence. Choose once at
// acquisition, before any proposal, provider reservation, or host effect.
// All ordinary checkpoints use this writer, including tool result transitions.
export function bindModelClaimEffects(claim: Claim, mode: Mode): ModelClaimEffects {
  const native = mode === 'postgres';
  const reserve: (kind: 'model', state: State) => ReturnType<ModelClaimEffects['reserveModel']> =
    native ? claim.reserveAsync : claim.reserve;
  const checkpoint = native ? claim.checkpointAsync : claim.checkpoint;
  const finish = native ? claim.finishAsync : claim.finish;
  const confirmFinish: ModelClaimEffects['confirmFinish'] = native
    ? claim.confirmTerminalFinishAsync
    : claim.confirmTerminalFinish;
  const release: ModelClaimEffects['release'] = native ? claim.releaseAsync : claim.release;
  if (
    native &&
    [reserve, checkpoint, finish, release].some((operation) => typeof operation !== 'function')
  )
    throw Object.assign(new Error('ASYNC_CHECKPOINT_UNAVAILABLE'), {
      code: 'ASYNC_CHECKPOINT_UNAVAILABLE'
    });
  return {
    reserveModel: (state) => reserve.call(claim, 'model', state),
    checkpoint: (state) => checkpoint.call(claim, state),
    finish: (state) => finish.call(claim, state),
    ...(typeof confirmFinish === 'function'
      ? { confirmFinish: (state) => confirmFinish.call(claim, state) }
      : {}),
    release: () => release.call(claim),
    finishClearsLease: native
  };
}

// Only for a claim rejected before effects were bound. If the native release
// itself is unavailable, leave its existing lease to expire rather than
// unlock through another backend.
export function releaseUnboundClaim(claim: Claim, mode: Mode): Awaitable<boolean> {
  if (mode === 'local') return claim.release();
  return typeof claim.releaseAsync === 'function' ? claim.releaseAsync() : false;
}

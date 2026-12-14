import type { Claim } from './contracts.mts';

type OnFailure = (error: unknown) => void;
export type ClaimHeartbeat = Readonly<{
  tick(signal: AbortSignal, onFailure: OnFailure): void;
  pending(): Promise<void> | undefined;
}>;

// Bind the renewal capability to the original owner and fence before the
// worker can dispatch. Native renewal never inherits the local capability.
export function bindClaimHeartbeat(
  claim: Pick<Claim, 'renew' | 'renewAsync'>,
  mode: 'postgres' | 'local'
): ClaimHeartbeat {
  if (mode === 'local') {
    const renew = claim.renew.bind(claim);
    return {
      tick(_signal, onFailure) {
        try {
          renew();
        } catch (error) {
          onFailure(error);
        }
      },
      pending: () => undefined
    };
  }

  if (typeof claim.renewAsync !== 'function')
    throw Object.assign(new Error('ASYNC_CHECKPOINT_UNAVAILABLE'), {
      code: 'ASYNC_CHECKPOINT_UNAVAILABLE'
    });

  const renew = claim.renewAsync.bind(claim);
  let inFlight: Promise<void> | undefined;
  return {
    tick(signal, onFailure) {
      // Never queue another lease writer while the previous one waits.
      if (inFlight || signal.aborted) return;
      try {
        inFlight = renew()
          .then(() => undefined, onFailure)
          .finally(() => {
            inFlight = undefined;
          });
      } catch (error) {
        onFailure(error);
      }
    },
    pending: () => inFlight
  };
}

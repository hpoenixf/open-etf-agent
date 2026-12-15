import type { Claim, DurableEvents, SessionPort, State } from './contracts.mts';
import type { Publication } from '../artifacts/publication.mts';
import { observeCommittedPublication } from './observation.mts';
import { decideRunControl } from './run-control.mts';

type PublicationClaim = Pick<
  Claim,
  | 'read'
  | 'readAsync'
  | 'publish'
  | 'publishAsync'
  | 'confirmInitialPublication'
  | 'confirmInitialPublicationAsync'
>;
type PublicationStore = Pick<SessionPort, 'confirmPublication' | 'confirmPublicationAsync'>;
type PublicationControl = {
  signal: AbortSignal;
  acknowledgement: 'require-response' | 'allow-initial-proof';
  checkpoint(receipt: object): void | Promise<unknown>;
  clearDeadline(): void;
  onPublication?: DurableEvents['onPublication'];
  noteUnconfirmed(): void;
};

function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}

// A proposal is not a committed tool receipt. Refuse both live work and a
// recovered checkpoint with an unresolved effect before asking Session to write.
export function assertPublicationReady(
  state: Pick<State, 'inFlight' | 'gatewayOutcome' | 'unknownEffects'>,
  pending: boolean
) {
  if (
    pending ||
    state.inFlight ||
    state.gatewayOutcome !== 'settled' ||
    state.unknownEffects.length
  )
    fail('OUTCOME_UNKNOWN');
}

// Runtime owns the order, never the truth of a publication. Bind the original
// claim once. A lost response permits at most one read of Session's witness,
// never a second publish, a new claim, or a different storage route.
export async function completeClaimPublication(
  claim: PublicationClaim,
  store: PublicationStore,
  mode: 'native-async' | 'existing',
  prepared: Publication,
  control: PublicationControl
) {
  const { signal } = control;
  signal.throwIfAborted();
  const route =
    mode === 'native-async'
      ? {
          native: true as const,
          publish: claim.publishAsync,
          prove: claim.confirmInitialPublicationAsync,
          read: claim.readAsync,
          confirm: store.confirmPublicationAsync
        }
      : {
          native: false as const,
          publish: claim.publish,
          prove: claim.confirmInitialPublication,
          read: claim.read,
          confirm: store.confirmPublication
        };
  if (
    route.native &&
    [route.publish, route.prove, route.read, route.confirm].some(
      (method) => typeof method !== 'function'
    )
  )
    fail('ASYNC_PUBLICATION_UNAVAILABLE');

  let committed;
  try {
    committed = route.native
      ? await route.publish.call(claim, prepared)
      : route.publish.call(claim, prepared);
  } catch (error) {
    let proof;
    if (control.acknowledgement === 'allow-initial-proof' && typeof route.prove === 'function') {
      signal.throwIfAborted();
      try {
        proof = route.native
          ? await route.prove.call(claim, prepared)
          : route.prove.call(claim, prepared);
      } catch {
        // An unreadable, stale or cancelled claim is not evidence of a commit.
      }
    }
    if (decideRunControl({ kind: 'publication-ack-missing', proof }).action !== 'continue')
      throw error;
    committed = { receipt: proof!.receipt, idempotent: false };
  }

  // Record the receipt before waiting on a checkpoint. A timeout here is not a
  // notification failure and must leave the original available for readback.
  const { receipt, idempotent } = committed;
  const checkpoint = control.checkpoint(receipt);
  if (checkpoint) await checkpoint;
  const confirmCurrent: () => Promise<void> | void = route.native
    ? async () => {
        signal.throwIfAborted();
        await route.read.call(claim);
        await route.confirm.call(store, receipt);
        signal.throwIfAborted();
      }
    : () => {
        signal.throwIfAborted();
        route.read.call(claim);
        route.confirm.call(store, receipt);
      };
  const first = confirmCurrent();
  if (first) await first;
  control.clearDeadline();

  if (control.onPublication) {
    const observed = await observeCommittedPublication(
      control.onPublication,
      { runId: prepared.runId, receipt: structuredClone(receipt), idempotent },
      signal
    );
    // Notification has no veto. A stale fence, cancellation or missing
    // canonical body does, including while the observer was running.
    const afterObserver = confirmCurrent();
    if (afterObserver) await afterObserver;
    if (!observed) {
      const decision = decideRunControl({ kind: 'committed-notification' });
      if (decision.action !== 'continue') fail(decision.reason);
      control.noteUnconfirmed();
    }
  }
  signal.throwIfAborted();
  if (route.native) await route.read.call(claim);
  else route.read.call(claim);
}

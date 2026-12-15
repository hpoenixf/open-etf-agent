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

// Select the writer, witness and readers before dispatch. An observer must
// not be able to switch the original claim or its Session's confirmation route.
export function bindClaimPublication(
  claim: PublicationClaim,
  store: PublicationStore,
  mode: 'native-async' | 'existing'
) {
  if (mode === 'native-async') {
    const { publishAsync: publish, confirmInitialPublicationAsync: prove, readAsync: read } = claim;
    const confirm = store.confirmPublicationAsync;
    if ([publish, prove, read, confirm].some((method) => typeof method !== 'function'))
      fail('ASYNC_PUBLICATION_UNAVAILABLE');
    return {
      native: true as const,
      publish: publish.bind(claim),
      prove: prove.bind(claim),
      read: read.bind(claim),
      confirm: confirm.bind(store)
    };
  }
  return {
    native: false as const,
    publish: claim.publish.bind(claim),
    prove: claim.confirmInitialPublication?.bind(claim),
    read: claim.read.bind(claim),
    confirm: store.confirmPublication.bind(store)
  };
}

// Runtime owns the order, never the truth of a publication. A lost response
// permits at most one read of Session's witness, never a second publish.
export async function completeClaimPublication(
  route: ReturnType<typeof bindClaimPublication>,
  prepared: Publication,
  control: PublicationControl
) {
  const { signal } = control;
  signal.throwIfAborted();
  let committed;
  try {
    committed = route.native ? await route.publish(prepared) : route.publish(prepared);
  } catch (error) {
    let proof;
    if (control.acknowledgement === 'allow-initial-proof' && typeof route.prove === 'function') {
      signal.throwIfAborted();
      try {
        proof = route.native ? await route.prove(prepared) : route.prove(prepared);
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
        await route.read();
        await route.confirm(receipt);
        signal.throwIfAborted();
      }
    : () => {
        signal.throwIfAborted();
        route.read();
        route.confirm(receipt);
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
  if (route.native) await route.read();
  else route.read();
}

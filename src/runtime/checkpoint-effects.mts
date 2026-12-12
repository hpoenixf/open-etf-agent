type RuntimeCheckpoint = {
  phase: string;
  inFlight?: unknown;
  unknownEffects?: unknown;
  gatewayOutcome?: unknown;
};

export type CancelledRuntimeCheckpoint = {
  readonly phase: 'terminal';
  readonly status: 'cancelled';
  readonly code: 'CANCELLED';
  readonly gatewayOutcome?: unknown;
};

function effectCallId(effect: unknown): unknown {
  return (effect as { callId?: unknown } | null | undefined)?.callId;
}

const failure = (code: string) => Object.assign(new Error(code), { code });

// The checkpoint phase, not a lingering dispatch pointer, decides whether a
// receipt was committed. Session uses this same transition inside its cancel transaction.
export function retainUnknownDispatch(state: RuntimeCheckpoint, dispatch = state.inFlight) {
  if (state.phase !== 'tool-dispatched' || !dispatch) return;
  state.unknownEffects ??= [];
  if (!Array.isArray(state.unknownEffects)) throw failure('INVALID_RUNTIME_CHECKPOINT');
  if (!state.unknownEffects.some((effect) => effectCallId(effect) === effectCallId(dispatch))) {
    // Older Session profiles can persist original/effective calls without a
    // top-level callId. Retain the original payload; do not synthesize identity.
    const cloned = structuredClone(dispatch);
    const fields =
      cloned !== null && typeof cloned === 'object'
        ? cloned
        : typeof cloned === 'string'
          ? Object.fromEntries(Object.entries(cloned))
          : {};
    state.unknownEffects.push({ ...fields, status: 'unknown', dispatched: true });
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCancellationInput(value: unknown): value is RuntimeCheckpoint {
  return record(value) && typeof value.phase === 'string';
}

export function cancelRuntimeCheckpoint(state: unknown): CancelledRuntimeCheckpoint {
  if (!isCancellationInput(state)) throw failure('INVALID_RUNTIME_CHECKPOINT');
  const cancelled = structuredClone(state);
  retainUnknownDispatch(cancelled);
  // Terminal uncertainty is owned by unknownEffects. Keep the complete dispatch
  // there, not a second large inFlight copy that cannot be resumed after cancel.
  delete cancelled.inFlight;
  if (cancelled.phase === 'model-reserved') cancelled.gatewayOutcome = 'unknown';
  return Object.assign(cancelled, {
    phase: 'terminal',
    status: 'cancelled',
    code: 'CANCELLED'
  } as const);
}

// Optional additive checkpoint fact. Absence is a legacy record, never a newly
// inferred settlement. This codec is shared with Session's minimal checkpoint parser.
export function validateGatewayOutcomeCheckpoint(
  state: { gatewayOutcome?: unknown; status?: unknown } | null | undefined
) {
  if (
    (state?.gatewayOutcome !== undefined &&
      state.gatewayOutcome !== 'settled' &&
      state.gatewayOutcome !== 'unknown') ||
    (state?.status === 'completed' && state.gatewayOutcome === 'unknown')
  )
    throw failure('INVALID_GATEWAY_OUTCOME');
}

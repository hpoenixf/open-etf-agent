type Dispatch = { callId: string };
type RuntimeCheckpoint = {
  phase: string;
  inFlight?: Dispatch | null;
  unknownEffects?: unknown;
  gatewayOutcome?: string;
  status?: string;
  code?: string | null;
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
  if (!state.unknownEffects.some((effect) => effectCallId(effect) === dispatch.callId))
    state.unknownEffects.push({
      ...structuredClone(dispatch),
      status: 'unknown',
      dispatched: true
    });
}
export function cancelRuntimeCheckpoint(state: RuntimeCheckpoint) {
  const cancelled = structuredClone(state);
  retainUnknownDispatch(cancelled);
  // Terminal uncertainty is owned by unknownEffects. Keep the complete dispatch
  // there, not a second large inFlight copy that cannot be resumed after cancel.
  delete cancelled.inFlight;
  if (cancelled.phase === 'model-reserved') cancelled.gatewayOutcome = 'unknown';
  cancelled.phase = 'terminal';
  cancelled.status = 'cancelled';
  cancelled.code = 'CANCELLED';
  return cancelled;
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

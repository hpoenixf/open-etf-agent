import { matchesOriginalReadCorrection, ORIGINAL_READ_CORRECTION } from './run-control.mts';
import type { RuntimeToolCall } from './proposal.mts';

type RunBinding = Readonly<{
  bindings: unknown;
  grantId: string;
  question: string;
  limits: unknown;
  config: unknown;
}>;
type Canonicalize = (value: unknown) => string | undefined;

function refuse(code: 'RUN_BINDINGS_MISMATCH' | 'RECOVERY_CORRECTION_MISMATCH'): never {
  throw Object.assign(new Error(code), { code });
}

// Runtime validates the stored Host version, checkpoint and observations before
// this identity comparison. These are observations, not authority to resume a Run.
export function assertSameRecoveredRun(
  original: RunBinding,
  requested: RunBinding,
  canonical: Canonicalize
): void {
  if (
    canonical(original.bindings) !== canonical(requested.bindings) ||
    original.grantId !== requested.grantId ||
    original.question !== requested.question ||
    canonical(original.limits) !== canonical(requested.limits) ||
    canonical(original.config) !== canonical(requested.config)
  )
    refuse('RUN_BINDINGS_MISMATCH');
}

type CorrectionValidation = Readonly<{ schemaVersion?: unknown; resultRef?: unknown }>;
type RecoveryResult = Readonly<{
  validation?: CorrectionValidation;
  partialPaths?: readonly unknown[];
  artifactEffects?: unknown;
  memoryEffect?: unknown;
}>;

type RecoveryMessage = Readonly<{
  role: string;
  calls?: readonly RuntimeToolCall[];
  callId?: string;
  result?: RecoveryResult;
}>;
type RecoveryCheckpoint = Readonly<{
  messages: readonly RecoveryMessage[];
  corrections?: unknown;
  failureCode?: unknown;
}>;
type CorrectionAuthority = Readonly<{
  verifyGroupRejections: (
    calls: readonly RuntimeToolCall[],
    results: readonly (RecoveryResult | undefined)[]
  ) => boolean;
  correctionEligible: (call: RuntimeToolCall, result: RecoveryResult) => boolean;
}>;

export function verifyRecoveredCorrectionHistory(
  state: RecoveryCheckpoint,
  host: CorrectionAuthority
): void {
  let count = 0;
  let partial = false;
  for (let i = 1; i < state.messages.length; i++) {
    const group = state.messages[i];
    if (group.role !== 'assistant') continue;
    // validateRuntimeCheckpoint already checks the actual call/result pairing.
    const calls = group.calls as readonly RuntimeToolCall[];
    const paired = calls.map((_, j) => state.messages[i + 1 + j]?.result);
    if (paired.some((r) => r?.validation?.schemaVersion === 'specialist-group-refusal@1')) {
      if (partial || !host.verifyGroupRejections(calls, paired))
        refuse('RECOVERY_CORRECTION_MISMATCH');
      count++;
      continue;
    }

    for (let j = 0; j < calls.length; j++) {
      const message = state.messages[i + 1 + j];
      if (message?.role !== 'tool') break;
      const result = message.result as RecoveryResult;
      if (
        (result.partialPaths || []).some(
          (path) => path === 'report.md' || path === 'manifest.json'
        ) ||
        result.artifactEffects ||
        result.memoryEffect
      )
        partial = true;
      if (
        !partial &&
        calls.length === 1 &&
        message.callId === calls[0].id &&
        host.correctionEligible(calls[0], result)
      ) {
        count++;
        const next = state.messages[i + 2];
        // Host only approves a recomputed, exact original validation record.
        const validation = result.validation as CorrectionValidation;
        if (
          validation.schemaVersion === ORIGINAL_READ_CORRECTION &&
          next &&
          !matchesOriginalReadCorrection({ kind: 'calls', calls: next.calls }, validation.resultRef)
        )
          refuse('RECOVERY_CORRECTION_MISMATCH');
      }
    }
  }
  if (
    !Number.isSafeInteger(state.corrections ?? 0) ||
    (state.corrections ?? 0) !== Math.min(count, 1) ||
    (count > 1 && state.failureCode !== 'CORRECTION_LIMIT')
  )
    refuse('RECOVERY_CORRECTION_MISMATCH');
}

type ReservedIdentifiers = Readonly<{
  rootId: string;
  runId: string;
  owner: string;
  fence: number;
}>;
type ReservedSnapshot = Readonly<{ phase: 'model-reserved'; rounds: number }> &
  (
    | Readonly<{ purpose?: undefined; working: Readonly<{ hash: string }> }>
    | Readonly<{ purpose: 'compaction'; summaryRequest: Readonly<{ hash: string }> }>
  );
type ReservedView = ReservedIdentifiers &
  Readonly<{ rootUsage: Readonly<{ model: number }>; snapshot: ReservedSnapshot }>;

type ReservationProjection = ReservedIdentifiers &
  Readonly<{ modelOrdinal: number; round: number; inputHash: string; purpose?: 'compaction' }>;
declare const mintedReservation: unique symbol;
type DispatchReceipt = ReservationProjection & { readonly [mintedReservation]: true };

// Runtime keeps its one authority private. Calling this factory again can never
// make a receipt recognizable by another authority; the WeakSet is the actual proof.
export function createModelReservationAuthority() {
  const minted = new WeakSet<DispatchReceipt>();
  function mint(view: ReservedView): DispatchReceipt {
    const receipt = Object.freeze({
      rootId: view.rootId,
      runId: view.runId,
      owner: view.owner,
      fence: view.fence,
      modelOrdinal: view.rootUsage.model,
      round: view.snapshot.rounds,
      ...(view.snapshot.purpose === 'compaction' ? { purpose: 'compaction' as const } : {}),
      inputHash:
        view.snapshot.purpose === 'compaction'
          ? view.snapshot.summaryRequest.hash
          : view.snapshot.working.hash
    }) as DispatchReceipt;
    minted.add(receipt);
    return receipt;
  }
  function project(input: unknown): ReservationProjection | null {
    const candidate = input as DispatchReceipt;
    return input && minted.has(candidate) ? { ...candidate } : null;
  }
  return { mint, project };
}

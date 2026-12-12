export const ORIGINAL_READ_CORRECTION = 'builtin-original-read-validation@1';

interface CorrectionProposalView {
  readonly kind?: unknown;
  readonly calls?: {
    readonly length?: unknown;
    readonly [index: number]:
      | {
          readonly name?: unknown;
          readonly arguments?: { readonly resultRef?: unknown } | null;
        }
      | null
      | undefined;
  } | null;
}

export function matchesOriginalReadCorrection(proposal: unknown, resultRef: unknown): boolean {
  const candidate = proposal as CorrectionProposalView | null | undefined;
  const call =
    candidate?.kind === 'calls' && candidate.calls?.length === 1 ? candidate.calls[0] : null;
  return (
    typeof resultRef === 'string' &&
    call?.name === 'read_result' &&
    call.arguments?.resultRef === resultRef &&
    Object.hasOwn(call.arguments, 'resultRef') &&
    Object.keys(call.arguments).length === 1
  );
}

export function controlErrorCode(error: unknown, fallback = 'EXECUTION_FAILED'): string {
  try {
    const code = (error as { readonly code?: unknown } | null | undefined)?.code;
    return typeof code === 'string' &&
      code.length > 0 &&
      code.length <= 200 &&
      !/[\u0000-\u001f\u007f]/.test(code)
      ? code
      : fallback;
  } catch {
    return fallback;
  }
}

type Proof<Kind extends string> = Readonly<{ kind: Kind; status?: string }> | null;

type ReservationCancellationProof = Proof<'same-fence-persisted-cancellation'>;

type ReservationCancellationDecision =
  | { action: 'return-without-finish'; status: 'cancelled'; reason: 'CANCELLED' }
  | { action: 'retain-reservation'; status: 'unconfirmed'; reason: 'CANCEL_COMMIT_UNCONFIRMED' };

export type RunControlFact =
  | { kind: 'failure'; code?: string }
  | { kind: 'group-refusal'; proved?: boolean }
  | {
      kind: 'tool-result';
      succeeded?: boolean;
      dispatched?: boolean;
      answerProved?: boolean;
      correctionProved?: boolean;
      ownerWebUrlRefusalProved?: boolean;
      budgetRefusalProved?: boolean;
    }
  | { kind: 'sealed-final'; reportPresent?: boolean; publicationCommitted?: boolean }
  | {
      kind: 'publication-ack-missing';
      proof?: Proof<'same-fence-initial-publication-committed'>;
    }
  | { kind: 'finish-ack-missing'; proof?: Proof<'same-fence-finish-committed'> }
  | {
      kind: 'post-publication-checkpoint-deadline';
      proof?: Proof<'same-fence-publication-and-settled-effects'>;
    }
  | {
      kind: 'operator-cancel-at-model-reservation';
      proof?: ReservationCancellationProof;
    }
  | { kind: 'committed-notification' }
  | { kind: 'secondary-failure'; required?: boolean; code: string };

export interface RunControlContext {
  readonly corrections?: number;
  readonly singleCall?: boolean;
  readonly hooks?: boolean;
  readonly partial?: boolean;
  readonly unknown?: boolean;
  readonly reportDelivery?: string;
  readonly requireReport?: boolean;
  readonly status?: string;
  readonly publicationCommitted?: boolean;
}

interface StopDecision {
  readonly action: 'stop';
  readonly reason: string;
}

export type RunControlDecision =
  | StopDecision
  | {
      action: 'continue';
      reason:
        | 'LOCAL_GROUP_CORRECTION'
        | 'TOOL_SETTLED'
        | 'LOCAL_CORRECTION'
        | 'LOCAL_WEB_URL_REFUSAL'
        | 'LOCAL_RESEARCH_TOOL_LIMIT'
        | 'PUBLICATION_COMMIT_VERIFIED'
        | 'COMMIT_PRESERVED_NOTIFICATION_UNCONFIRMED'
        | 'PRIMARY_CAUSE_PRESERVED';
    }
  | { action: 'publish-answer'; reason: 'REPORT_CITATIONS_DEGRADED' }
  | { action: 'finalize'; reason: 'SEALED_FINAL' }
  | {
      action: 'unconfirmed';
      reason: 'PUBLICATION_COMMIT_UNCONFIRMED' | 'FINISH_COMMIT_UNCONFIRMED';
    }
  | { action: 'preserve'; reason: 'FINISH_COMMIT_VERIFIED' }
  | {
      action: 'return-without-finish';
      status: 'unconfirmed';
      reason: 'POST_PUBLICATION_CHECKPOINT_TIMEOUT';
    }
  | { action: 'legacy'; reason: 'POST_PUBLICATION_CHECKPOINT_UNPROVEN' }
  | ReservationCancellationDecision;

function decideReservationCancellation(
  proof?: ReservationCancellationProof
): ReservationCancellationDecision {
  return proof?.kind === 'same-fence-persisted-cancellation'
    ? { action: 'return-without-finish', status: 'cancelled', reason: 'CANCELLED' }
    : {
        action: 'retain-reservation',
        status: 'unconfirmed',
        reason: 'CANCEL_COMMIT_UNCONFIRMED'
      };
}

type ReservationCancellationOutcome = {
  status: ReservationCancellationDecision['status'];
  code: ReservationCancellationDecision['reason'];
  gatewayOutcome: 'unknown';
};

// The earlier durable reservation prevents redispatch. This projection is not
// a Session write, a claim release, or proof that the provider stopped.
export function projectReservationCancellation<Outcome extends object>(
  outcome: Outcome,
  sameFencePersistedCancellation: boolean
): Omit<Outcome, keyof ReservationCancellationOutcome> & ReservationCancellationOutcome {
  const proof =
    sameFencePersistedCancellation === true
      ? ({ kind: 'same-fence-persisted-cancellation' } as const)
      : undefined;
  const decision = decideReservationCancellation(proof);
  return {
    ...outcome,
    status: decision.status,
    code: decision.reason,
    gatewayOutcome: 'unknown'
  };
}

function stop(reason: string): StopDecision {
  return { action: 'stop', reason };
}

function noUnsettledToolEffects(context: RunControlContext): boolean {
  return !context.hooks && !context.partial && !context.unknown;
}

function invalidControlFact(_fact: never): never {
  throw Object.assign(new Error('INVALID_CONTROL_FACT'), { code: 'INVALID_CONTROL_FACT' });
}

// Runtime's decision owner. This is not an authority, budget, execution or storage
// service: only the original owners may validate facts and perform their effects.
// No caller-supplied error string is evidence of settlement or retry permission.
export function decideRunControl(
  fact: RunControlFact,
  context: RunControlContext = {}
): RunControlDecision {
  switch (fact.kind) {
    case 'failure':
      return stop(fact.code || 'EXECUTION_FAILED');
    case 'group-refusal':
      if (!fact.proved) return stop('TOOL_REJECTED');
      return (context.corrections ?? 0) >= 1
        ? stop('CORRECTION_LIMIT')
        : { action: 'continue', reason: 'LOCAL_GROUP_CORRECTION' };
    case 'tool-result':
      if (fact.answerProved && context.singleCall && noUnsettledToolEffects(context))
        return { action: 'publish-answer', reason: 'REPORT_CITATIONS_DEGRADED' };
      if (fact.succeeded) return { action: 'continue', reason: 'TOOL_SETTLED' };
      if (fact.correctionProved && context.singleCall && noUnsettledToolEffects(context)) {
        return (context.corrections ?? 0) >= 1
          ? stop('CORRECTION_LIMIT')
          : { action: 'continue', reason: 'LOCAL_CORRECTION' };
      }
      // A proved refusal gives the model local feedback, not retry or fetch authority.
      if (
        fact.ownerWebUrlRefusalProved === true &&
        fact.dispatched === false &&
        noUnsettledToolEffects(context)
      )
        return { action: 'continue', reason: 'LOCAL_WEB_URL_REFUSAL' };
      if (
        fact.budgetRefusalProved === true &&
        fact.dispatched === false &&
        noUnsettledToolEffects(context)
      )
        return { action: 'continue', reason: 'LOCAL_RESEARCH_TOOL_LIMIT' };
      return stop(fact.dispatched ? 'TOOL_FAILED' : 'TOOL_REJECTED');
    case 'sealed-final':
      if (context.unknown) return stop('OUTCOME_UNKNOWN');
      if (context.reportDelivery === 'artifact-required@1' && !fact.reportPresent)
        return stop('REPORT_ARTIFACT_REQUIRED');
      if (context.requireReport && !fact.reportPresent && !fact.publicationCommitted)
        return stop('REPORT_REQUIRED');
      return { action: 'finalize', reason: 'SEALED_FINAL' };
    case 'publication-ack-missing':
      return fact.proof?.kind === 'same-fence-initial-publication-committed'
        ? { action: 'continue', reason: 'PUBLICATION_COMMIT_VERIFIED' }
        : { action: 'unconfirmed', reason: 'PUBLICATION_COMMIT_UNCONFIRMED' };
    case 'finish-ack-missing':
      return fact.proof?.kind === 'same-fence-finish-committed' && fact.proof.status === 'completed'
        ? { action: 'preserve', reason: 'FINISH_COMMIT_VERIFIED' }
        : { action: 'unconfirmed', reason: 'FINISH_COMMIT_UNCONFIRMED' };
    case 'post-publication-checkpoint-deadline':
      return fact.proof?.kind === 'same-fence-publication-and-settled-effects'
        ? {
            action: 'return-without-finish',
            status: 'unconfirmed',
            reason: 'POST_PUBLICATION_CHECKPOINT_TIMEOUT'
          }
        : { action: 'legacy', reason: 'POST_PUBLICATION_CHECKPOINT_UNPROVEN' };
    case 'operator-cancel-at-model-reservation':
      return decideReservationCancellation(fact.proof);
    case 'committed-notification':
      return { action: 'continue', reason: 'COMMIT_PRESERVED_NOTIFICATION_UNCONFIRMED' };
    case 'secondary-failure':
      // Cleanup must not replace cancellation, an unknown outcome or the original failure.
      // Required readback does not retract a committed Root publication.
      return context.status === 'completed' && fact.required && !context.publicationCommitted
        ? stop(fact.code)
        : { action: 'continue', reason: 'PRIMARY_CAUSE_PRESERVED' };
    default:
      return invalidControlFact(fact);
  }
}

const controlObservationCodes = Object.freeze({
  'child-cleanup': 'CHILD_CLEANUP_FAILED',
  'publication-notification': 'PUBLICATION_NOTIFICATION_UNCONFIRMED',
  'pdf-cleanup': 'PDF_CLEANUP_FAILED',
  'result-readback': 'RESULT_READBACK_FAILED',
  log: 'LOG_WRITE_FAILED',
  'hook-release': 'HOOK_RELEASE_FAILED'
});

function isControlObserver(value: unknown): value is keyof typeof controlObservationCodes {
  return typeof value === 'string' && Object.hasOwn(controlObservationCodes, value);
}

type ObservationView = Readonly<{
  runId?: unknown;
  owner?: unknown;
  code?: unknown;
  status?: unknown;
}>;

// Session separately validates the outer checkpoint. Treat its optional
// observation list as unknown until the observation-specific checks pass.
export function validateControlObservations(state: unknown, runId?: string): void {
  const list = (state as Readonly<{ controlObservations?: unknown }>).controlObservations;
  if (list === undefined) return;
  if (!Array.isArray(list) || list.length > 32) throw new Error('INVALID_CONTROL_OBSERVATIONS');
  const observations: readonly unknown[] = list;
  for (const value of observations) {
    const fact = value as ObservationView | null;
    if (
      !fact ||
      Object.keys(fact).sort().join(',') !== 'code,owner,runId,status' ||
      typeof fact.runId !== 'string' ||
      !fact.runId ||
      !isControlObserver(fact.owner) ||
      typeof fact.code !== 'string' ||
      !/^[A-Z][A-Z0-9_]{0,79}$/.test(fact.code) ||
      fact.status !== 'unconfirmed' ||
      controlObservationCodes[fact.owner] !== fact.code ||
      (runId !== undefined && fact.runId !== runId)
    ) {
      throw new Error('INVALID_CONTROL_OBSERVATIONS');
    }
  }
}

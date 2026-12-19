import type { TaskRef } from './contracts.mts';
import type { readResearchDeliveryParts } from './delivery-parts.mts';

type DeliveryTail = Pick<ReturnType<typeof readResearchDeliveryParts>[number], 'receipt'>;
type RecoveryRun = {
  runId: string;
  rootId: string;
  status: string;
  rootStatus: string;
  owner: string | null;
  leaseUntil: number;
  rootUsage: { model: number; tool: number };
  definition: { deadlineAt: number };
  snapshot: {
    phase: string;
    code?: string | null;
    gatewayOutcome?: string;
    unknownEffects?: readonly unknown[];
    partialEffects?: readonly unknown[];
    proposal?: { calls?: readonly { name: string; id: string }[] } | null;
    cursor: number;
  };
};
import {
  inspectResearchTask,
  readResearchDelivery,
  readResearchOutput,
  workResearchTask,
  inspectResearchCapacity
} from './project.mts';
import { RESEARCH_DELIVERY_TOOL, deliveryCanonical, deliverySha256 } from './delivery-parts.mts';

function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}

export function modelOutcomeUnknown(state: { phase: string; gatewayOutcome?: string }) {
  return state.phase === 'model-reserved' || state.gatewayOutcome === 'unknown';
}

// This is an observation of the original Session. Runtime/Session continue to
// own the only transition and debit authorities.
export function classifyResearchRecovery(
  run: RecoveryRun,
  parts: readonly DeliveryTail[] = [],
  now = Date.now()
) {
  if (!run || !Number.isSafeInteger(now) || now < 0) fail('INVALID_RECOVERY_OBSERVATION');
  const state = run.snapshot;
  const common = {
    schemaVersion: 'research-recovery@1',
    runId: run.runId,
    rootId: run.rootId,
    status: run.status,
    checkpoint: state.phase,
    code: state.code ?? null,
    usage: structuredClone(run.rootUsage),
    checkpointHash: deliverySha256(deliveryCanonical(state)),
    deliveredParts: parts.length,
    deliveredTail: parts.at(-1)?.receipt.chainHash ?? null,
    implicitReplay: false,
    refund: false
  };
  if (run.status === 'cancelled' || run.rootStatus === 'cancelled')
    return { ...common, action: 'read-only', reason: 'user-cancelled', canResume: false };
  const unknown =
    state.gatewayOutcome === 'unknown' ||
    (state.unknownEffects?.length ?? 0) > 0 ||
    Boolean(state.partialEffects?.length);
  if (run.status !== 'active' || run.rootStatus !== 'active')
    return {
      ...common,
      action: 'read-only',
      reason: unknown ? 'terminal-outcome-unknown' : 'already-terminal',
      canResume: false
    };
  if (run.owner !== null && run.leaseUntil > now)
    return {
      ...common,
      action: 'wait-owner',
      reason: 'original-lease-active',
      canResume: false,
      leaseUntil: run.leaseUntil
    };
  if (modelOutcomeUnknown(state))
    return { ...common, action: 'read-only', reason: 'model-outcome-unknown', canResume: false };
  if (state.unknownEffects?.length || state.partialEffects?.length)
    return { ...common, action: 'read-only', reason: 'tool-outcome-unknown', canResume: false };
  if (state.phase === 'tool-dispatched') {
    const call = state.proposal?.calls?.[state.cursor];
    const receipt =
      call?.name === RESEARCH_DELIVERY_TOOL &&
      parts.find((part) => part.receipt.callId === call.id);
    return receipt
      ? {
          ...common,
          action: 'reconcile-receipt',
          reason: 'committed-local-delivery',
          canResume: true
        }
      : { ...common, action: 'read-only', reason: 'tool-outcome-unknown', canResume: false };
  }
  if (state.phase === 'awaiting-response')
    return {
      ...common,
      action: 'await-response',
      reason: 'original-question-pending',
      canResume: false
    };
  if (
    ['ready', 'working-input', 'proposal-sealed', 'result-committed', 'result-consumed'].includes(
      state.phase
    )
  ) {
    if (run.definition.deadlineAt <= now)
      return {
        ...common,
        action: 'settle-expiry',
        reason: 'original-deadline-expired',
        canResume: true
      };
    return { ...common, action: 'resume', reason: 'original-checkpoint-safe', canResume: true };
  }
  return { ...common, action: 'read-only', reason: 'unsupported-checkpoint', canResume: false };
}

export async function inspectResearchRecovery({
  projectDir,
  runId,
  now = Date.now()
}: TaskRef & { now?: number }) {
  const { run } = await inspectResearchTask({ projectDir, runId });
  if (!run) fail('RECOVERY_RUN_NOT_MATERIALIZED');
  const delivery = await readResearchDelivery({ projectDir, runId });
  const recovery = classifyResearchRecovery(run, delivery.parts as readonly DeliveryTail[], now);
  const capacity = await inspectResearchCapacity({ projectDir, runId });
  return { recovery, delivery, capacity };
}

export async function resumeResearchDelivery({
  projectDir,
  runId,
  ...controls
}: Parameters<typeof workResearchTask>[0]) {
  const before = await inspectResearchRecovery({ projectDir, runId });
  if (!before.recovery.canResume) return { resumed: false, ...before };
  const result = await workResearchTask({ projectDir, runId, ...controls });
  const after = await inspectResearchRecovery({ projectDir, runId });
  // A prior immutable ordinal must survive every transition, including a
  // terminal error returned by the original engine.
  if (
    before.delivery.parts.some(
      (part: unknown, i: number) =>
        deliveryCanonical(part) !== deliveryCanonical(after.delivery.parts[i])
    )
  )
    fail('RECOVERY_DELIVERY_CHANGED');
  const workerStatus = 'workerStatus' in result ? result.workerStatus : undefined;
  return {
    resumed: workerStatus !== 'busy',
    workerStatus,
    before: before.recovery,
    ...after
  };
}

export async function readResearchRecoveryOutput({ projectDir, runId }: TaskRef) {
  const observation = await inspectResearchRecovery({ projectDir, runId });
  let output = null;
  try {
    output = await readResearchOutput({ projectDir, runId });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'PROJECT_REPORT_NOT_READY') throw error;
  }
  return { ...observation, output };
}

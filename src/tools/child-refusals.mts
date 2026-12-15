import {
  isNativeSpecialistProofOwner,
  specialistGroupRefusal,
  specialistHistoricalGroup
} from '../child/specialist.mts';
import {
  childExecutionGroupRefusal,
  childExecutionHistoricalGroup,
  childExecutionInputRefusal,
  isNativeSerialChildProofOwner
} from '../child/execution.mts';
import { sha256 } from '../artifacts/source.mts';
import { checkpointJsonStable, recoveryFail } from './host-checkpoint.mts';
import { fields } from './host-input.mts';
import type { RuntimeToolCall as Call } from '../runtime/proposal.mts';
import type { Correction, ReplayResult, ToolHostOptions } from './host-contract.mts';

type Scope = Pick<ToolHostOptions, 'runIdentity' | 'allowedTools' | 'allowedDocuments'> & {
  originals: ReadonlyMap<string, unknown>;
  selected: ReadonlySet<string>;
  hooks: boolean;
  protectedMode: boolean;
  definitionsHash: string;
  canonical: (value: unknown) => string;
};

// Child and Specialist retain their private, identity-based owner registries.
// This boundary admits their evidence for the selected Host and Run only. It
// cannot execute any binding or debit a claim, even to reconstruct a receipt.
export function bindChildRefusals({
  originals,
  selected,
  hooks,
  protectedMode,
  runIdentity,
  definitionsHash,
  allowedTools,
  allowedDocuments,
  canonical
}: Scope) {
  type ChildProof = Correction & { runId: string; grantId: string };
  type GroupProof = {
    schemaVersion: 'specialist-group-refusal@1';
    runId: string;
    ownerBinding: unknown;
    groupHash: string;
    callIds: readonly string[];
    ownerCallId: string;
  };
  function childInputProof(
    call: Call,
    context: { historical: true; result: ReplayResult } | { error: unknown }
  ) {
    if (
      hooks ||
      protectedMode ||
      !runIdentity ||
      !selected.has(call?.name) ||
      !checkpointJsonStable(call)
    )
      return null;
    const owner = originals.get(call.name),
      proof = childExecutionInputRefusal(owner, call, {
        ...context,
        allowedTools,
        allowedDocuments
      });
    const verify = (value: ChildProof | null) =>
      !value || value.runId !== runIdentity.runId || value.grantId !== runIdentity.grantId
        ? null
        : { ...value, hostDefinitionsHash: definitionsHash };
    if (isNativeSerialChildProofOwner(owner)) return Promise.resolve(proof).then(verify);
    if (proof instanceof Promise) recoveryFail('Asynchronous Child input proof required');
    return verify(proof);
  }
  function verifyChildInputRejection(call: Call, result: ReplayResult) {
    try {
      fields(result, ['callId', 'status', 'dispatched', 'error', 'validation', 'durationMs']);
    } catch {
      recoveryFail('Child input rejection shape mismatch');
    }
    const checked = (expected: ChildProof | null) => {
      if (
        !expected ||
        canonical(expected) !== canonical(result.validation) ||
        result.callId !== call.id ||
        result.status !== 'rejected' ||
        result.dispatched !== false ||
        result.error !== expected.code ||
        typeof result.durationMs !== 'number' ||
        !Number.isFinite(result.durationMs) ||
        result.durationMs < 0
      )
        recoveryFail('Child input rejection owner mismatch');
      return true;
    };
    const expected = childInputProof(call, { historical: true, result });
    return hasNativeSerialChild || expected instanceof Promise
      ? Promise.resolve(expected).then(checked)
      : checked(expected);
  }
  const hasNativeSerialChild = [...originals.values()].some(isNativeSerialChildProofOwner);
  const hasNativeGroupProof =
    hasNativeSerialChild || [...originals.values()].some(isNativeSpecialistProofOwner);
  function canProveGroup(calls: readonly Call[]) {
    return (
      !hooks &&
      !protectedMode &&
      runIdentity &&
      Array.isArray(calls) &&
      calls.length >= 2 &&
      calls.every(
        (call) =>
          selected.has(call.name) && call.name !== 'ask_response' && checkpointJsonStable(call)
      )
    );
  }
  function groupFacts(calls: readonly Call[], historical: boolean) {
    return [...originals.values()].flatMap((b) => [
      specialistGroupRefusal(b, calls, historical),
      childExecutionGroupRefusal(b, calls, historical)
    ]);
  }
  function groupRefusals(calls: readonly Call[], historical = false) {
    if (!canProveGroup(calls)) return null;
    if (hasNativeGroupProof) recoveryFail('Asynchronous group proof required');
    const facts = groupFacts(calls, historical).filter((fact) => {
      if (fact instanceof Promise) recoveryFail('Asynchronous group proof required');
      return fact !== null;
    });
    return projectGroupRefusals(calls, facts);
  }
  async function groupRefusalsAsync(calls: readonly Call[], historical = false) {
    if (!canProveGroup(calls)) return null;
    const facts = (await Promise.all(groupFacts(calls, historical))).filter(
      (fact) => fact !== null
    );
    return projectGroupRefusals(calls, facts);
  }
  function projectGroupRefusals(calls: readonly Call[], facts: readonly GroupProof[]) {
    if (facts.length !== 1) return null;
    const fact = facts[0];
    if (fact.runId !== runIdentity!.runId) recoveryFail('Group owner Run mismatch');
    return calls.map((call) => ({
      callId: call.id,
      status: 'rejected',
      dispatched: false,
      error:
        call.id === fact.ownerCallId ? 'SPECIALIST_SINGLE_CALL_REQUIRED' : 'GROUP_NOT_DISPATCHED',
      validation: {
        ...fact,
        code:
          call.id === fact.ownerCallId ? 'SPECIALIST_SINGLE_CALL_REQUIRED' : 'GROUP_NOT_DISPATCHED',
        repairable: true,
        requestHash: sha256(canonical(call))
      },
      durationMs: 0
    }));
  }
  async function verifyMember(call: Call, result: ReplayResult) {
    const raw = [...originals.values()].flatMap((b) => [
      specialistHistoricalGroup(b, call.id),
      childExecutionHistoricalGroup(b, call.id)
    ]);
    const groups = (hasNativeGroupProof ? await Promise.all(raw) : raw).filter((group) => {
      if (group instanceof Promise) recoveryFail('Asynchronous group history proof required');
      return group !== null;
    });
    if (groups.length !== 1) recoveryFail('Group history owner missing');
    const history = groups[0];
    const proved = hasNativeGroupProof
      ? await groupRefusalsAsync(history, true)
      : groupRefusals(history, true);
    const expected = proved?.find((r) => r.callId === call.id);
    if (
      !expected ||
      canonical(expected) !== canonical(result) ||
      canonical(history.find((c) => c.id === call.id)) !== canonical(call)
    )
      recoveryFail('Group result identity mismatch');
  }
  const groups = {
    rejectProposalGroup: (calls: readonly Call[]) => groupRefusals(calls, false),
    verifyGroupRejections(calls: readonly Call[], rejections: readonly unknown[]) {
      const expected = groupRefusals(calls, true);
      if (!expected || canonical(expected) !== canonical(rejections))
        recoveryFail('Group refusal proof mismatch');
      return true;
    },
    ...(hasNativeSerialChild ? { nativeSerialChildProofs: true } : {}),
    ...(hasNativeGroupProof
      ? {
          rejectProposalGroupAsync: (calls: readonly Call[]) => groupRefusalsAsync(calls, false),
          async verifyGroupRejectionsAsync(calls: readonly Call[], rejections: readonly unknown[]) {
            const expected = await groupRefusalsAsync(calls, true);
            if (!expected || canonical(expected) !== canonical(rejections))
              recoveryFail('Group refusal proof mismatch');
            return true;
          }
        }
      : {})
  };
  return {
    groups,
    verifyMember,
    hasNativeSerialChild,
    inputProof: childInputProof,
    verifyInput: verifyChildInputRejection
  };
}

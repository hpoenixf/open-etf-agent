// In-process, closed synthetic Stage rehearsal; no HTTP selection, database source or user text.
import { currentOwnerRequest } from '../conversation-owner-context.mjs';
import { buildSyntheticReference, recentReferencePolicy, syntheticOwnerCasePrompt } from './ab.mjs';

const launchers = new WeakSet();
const runs = new WeakSet();
export const isOwnerReferenceRehearsal = (value) => launchers.has(value);

// A trusted host must supply the verified owner/workspace binding and the exact registered
// conversation/message assignment. approve is synchronous cached host authority (not a header).
export function createOwnerReferenceRehearsal({ scope, approve, caseFor }) {
  if (
    !scope ||
    typeof scope.workspaceId !== 'string' ||
    !scope.workspaceId ||
    typeof scope.ownerId !== 'string' ||
    !scope.ownerId ||
    typeof approve !== 'function' ||
    typeof caseFor !== 'function'
  )
    throw Error('OWNER_REFERENCE_REHEARSAL_CONFIG');
  const identity = Object.freeze({ workspaceId: scope.workspaceId, ownerId: scope.ownerId });
  const launcher = Object.freeze({
    workspaceId: identity.workspaceId,
    bind(projectId, conversationId, messageId) {
      if (projectId !== identity.workspaceId) return undefined;
      const selection = caseFor(conversationId, messageId);
      if (
        !selection ||
        !['off', 'on'].includes(selection.arm) ||
        !syntheticOwnerCasePrompt(selection.caseId)
      )
        return undefined;
      const bound = Object.freeze({
        ...identity,
        conversationId,
        messageId,
        caseId: selection.caseId,
        arm: selection.arm
      });
      const result = Object.freeze({ bound, approved: () => approve(bound) });
      runs.add(result);
      return result;
    }
  });
  launchers.add(launcher);
  return launcher;
}

export function ownerReferenceDispatchHooks(trial, { definition, ownerAdmission }) {
  if (
    !runs.has(trial) ||
    ownerAdmission !== true ||
    definition.schedule ||
    definition.memoryMode !== undefined ||
    definition.ownerMemoryCaptureBinding !== undefined ||
    definition.dailyBriefBudget !== undefined ||
    definition.geminiPublicSha256 !== undefined ||
    definition.sourceManifestSha256 !== null ||
    definition.projectId !== trial.bound.workspaceId ||
    currentOwnerRequest(definition.question) !== syntheticOwnerCasePrompt(trial.bound.caseId)
  )
    return undefined;

  // The reservation object is the trusted, one-attempt key shared by the admitted input and
  // the direct gateway call. Do not modify or retain either the canonical input or checkpoint.
  const pending = new WeakMap();
  const approvedEpoch = () => {
    try {
      return trial.approved();
    } catch {
      return null;
    }
  };
  return {
    async prepare(input, ticket, budget) {
      if (
        !ticket ||
        ticket.runId !== definition.runId ||
        ticket.rootId !== definition.runId ||
        ticket.modelOrdinal !== 1 ||
        !input.reservation
      )
        return;
      const epoch = approvedEpoch();
      if (typeof epoch !== 'string' || !epoch) return;
      const messagesFor = (block) => [
        { role: 'system', content: recentReferencePolicy },
        ...(block ? [block] : []),
        ...input.messages
      ];
      const withinWindow = (block) =>
        budget.measure({
          ...input,
          messages: messagesFor(block)
        }) <= budget.maxBytes;
      if (!withinWindow()) return;
      let block;
      try {
        block =
          trial.bound.arm === 'on'
            ? await buildSyntheticReference(trial.bound.caseId, withinWindow)
            : null;
      } catch {
        return; // Trial diagnostics belong to the host; preserve the original ordinary request.
      }
      if (approvedEpoch() !== epoch) return;
      pending.set(input.reservation, { epoch, messages: messagesFor(block) });
    },
    project(input) {
      const value = pending.get(input.reservation);
      pending.delete(input.reservation);
      // Final same-route authority check; disappearance never triggers provider fallback.
      return value && approvedEpoch() === value.epoch ? value.messages : input.messages;
    }
  };
}

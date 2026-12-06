import { createHash } from 'node:crypto';

const keysAre = (value, keys) =>
  value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.keys(value).sort().join(',') === keys;
const id = (value) =>
  typeof value === 'string' &&
  /^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,199}$/.test(value) &&
  !value.includes('://');
const fail = (code) => {
  throw Object.assign(new Error(code), { code });
};
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Run only from the authenticated confirmation action. Drafts are resolved
// from the owner's existing conversation by the host, not supplied as JSON
// fields by the browser or by a model. No scheduler is started here.
export function createOnceScheduleConfirmer({ readDraft, confirmOnce, maxLatenessMs }) {
  if (
    typeof readDraft !== 'function' ||
    typeof confirmOnce !== 'function' ||
    !Number.isSafeInteger(maxLatenessMs) ||
    maxLatenessMs < 1
  )
    fail('SCHEDULE_CONFIRM_CONFIG');
  return async ({ session, confirmation }) => {
    if (session?.role !== 'owner' || !id(session.workspaceId)) fail('SCHEDULE_CONFIRM_NOT_FOUND');
    if (
      !keysAre(confirmation, 'confirm,conversationId,draftId,revision') ||
      confirmation.confirm !== true ||
      !id(confirmation.conversationId) ||
      !id(confirmation.draftId) ||
      !Number.isSafeInteger(confirmation.revision) ||
      confirmation.revision < 1
    )
      fail('SCHEDULE_EXPLICIT_CONFIRMATION_REQUIRED');
    const { conversationId, draftId, revision } = confirmation;
    const scope = { workspaceId: session.workspaceId, conversationId, draftId };
    const draft = await readDraft(scope);
    if (
      !draft ||
      draft.workspaceId !== scope.workspaceId ||
      draft.conversationId !== conversationId ||
      draft.draftId !== draftId
    )
      fail('SCHEDULE_CONFIRM_NOT_FOUND');
    if (draft.revision !== revision) fail('SCHEDULE_CONFIRM_STALE_DRAFT');
    if (
      draft.kind !== 'once' ||
      draft.state !== 'draft' ||
      draft.emailEnabled !== false ||
      typeof draft.question !== 'string' ||
      !draft.question.trim() ||
      typeof draft.timeZone !== 'string' ||
      typeof draft.scheduledAt !== 'string' ||
      !Number.isFinite(Date.parse(draft.scheduledAt))
    )
      fail('SCHEDULE_CONFIRM_UNSUPPORTED_DRAFT');
    // Replay the same native occurrence identity, including the frozen instant.
    // The native confirm port must enforce its own durable replay/conflict rules.
    return confirmOnce({
      ...scope,
      confirmOnce: true,
      question: draft.question,
      schedule: {
        scheduleId: 'draft-' + digest([scope.workspaceId, conversationId, draftId]),
        definitionRevision: revision,
        scheduledInstant: draft.scheduledAt,
        timeZone: draft.timeZone,
        maxLatenessMs
      }
    });
  };
}

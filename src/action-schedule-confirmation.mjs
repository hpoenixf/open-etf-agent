import { createActionConfirmations } from './action-confirmation.mjs';

const fail = (code) => {
  throw Object.assign(new Error(code), { code });
};
// These Project checks fail before the task or occurrence is written.
const nativeRejections = new Set([
  'SCHEDULE_CONFIRM_NOT_FOUND',
  'SCHEDULE_CONFIRM_STALE_DRAFT',
  'SCHEDULE_CONFIRM_UNSUPPORTED_DRAFT',
  'SCHEDULE_EXPLICIT_CONFIRMATION_REQUIRED',
  'SCHEDULE_PROJECT_UNAVAILABLE',
  'PROJECT_LIVE_APPROVAL_REQUIRED',
  'PROJECT_CONFIG_CONFLICT'
]);

// Bind the scheduling owner's existing typed intent, card builder and confirmer.
// The host resolves the authenticated session and native port for each request.
export function openOnceScheduleActions({
  directory,
  session,
  conversationId,
  timeZone,
  maxLatenessMs,
  clock,
  previewScheduleDraft,
  createOnceScheduleConfirmer,
  confirmOnce,
  readReceipt
}) {
  if (session?.role !== 'owner' || typeof session.workspaceId !== 'string')
    fail('SCHEDULE_CONFIRM_NOT_FOUND');
  if (
    typeof previewScheduleDraft !== 'function' ||
    typeof createOnceScheduleConfirmer !== 'function' ||
    typeof confirmOnce !== 'function' ||
    !Number.isSafeInteger(maxLatenessMs) ||
    maxLatenessMs < 1
  ) {
    fail('SCHEDULE_CONFIRM_CONFIG');
  }
  const workspaceId = session.workspaceId;
  const adapter = {
    id: 'once-schedule@1',
    preview(intent, { createdAt }) {
      const preview = previewScheduleDraft(intent, { nowMs: createdAt, timeZone });
      if (preview.kind !== 'once' || preview.emailEnabled !== false)
        fail('SCHEDULE_CONFIRM_UNSUPPORTED_DRAFT');
      // A draft ID is immutable in this journal. An edited draft uses a new ID.
      return { preview, definitionRevision: 1, maxLatenessMs };
    },
    execute(draft) {
      const { preview, definitionRevision, maxLatenessMs: frozenLateness } = draft.card;
      const confirm = createOnceScheduleConfirmer({
        maxLatenessMs: frozenLateness,
        readDraft: async (key) => {
          if (
            key.workspaceId !== draft.workspaceId ||
            key.conversationId !== draft.conversationId ||
            key.draftId !== draft.id
          )
            return null;
          return { ...preview, ...key, revision: definitionRevision };
        },
        confirmOnce
      });
      return confirm({
        session,
        confirmation: {
          confirm: true,
          conversationId: draft.conversationId,
          draftId: draft.id,
          revision: definitionRevision
        }
      });
    },
    rejectionCode(error) {
      return nativeRejections.has(error?.code) ? error.code : null;
    },
    ...(readReceipt ? { lookup: readReceipt } : {})
  };
  return createActionConfirmations({ directory, workspaceId, conversationId, clock, adapter });
}

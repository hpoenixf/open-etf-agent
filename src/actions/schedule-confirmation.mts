import { createActionConfirmations } from '../action-confirmation.mjs';

type Session = Readonly<{ role: string; workspaceId: string }>;
type Key = Readonly<{ workspaceId: string; conversationId: string; draftId: string }>;
type Once = Readonly<{
  kind: 'once';
  state: 'draft';
  scheduledAt: string;
  question: string;
  timeZone: string;
  emailEnabled: false;
}>;
type Card = Readonly<{ preview: Once; definitionRevision: number; maxLatenessMs: number }>;
type Draft = Readonly<{
  workspaceId: string;
  conversationId: string;
  id: string;
  revision: string;
  card: Card;
}>;
type NativeRequest = Key &
  Readonly<{
    confirmOnce: true;
    question: string;
    schedule: {
      scheduleId: string;
      definitionRevision: number;
      scheduledInstant: string;
      timeZone: string;
      maxLatenessMs: number;
    };
  }>;
type ConfirmInput = {
  session: Session;
  confirmation: { confirm: true; conversationId: string; draftId: string; revision: number };
};
type Port<Result> = (request: NativeRequest) => Promise<Result>;
type Host<Result> = {
  directory: string;
  session: Session;
  conversationId: string;
  timeZone: string;
  maxLatenessMs: number;
  clock?: () => number;
  previewScheduleDraft(
    input: unknown,
    clock: { nowMs: number; timeZone: string }
  ): Once | { kind: 'daily-watch' };
  createOnceScheduleConfirmer(options: {
    maxLatenessMs: number;
    readDraft: (key: Key) => Promise<(Once & Key & { revision: number }) | null>;
    confirmOnce: Port<Result>;
  }): (input: ConfirmInput) => Promise<Result>;
  confirmOnce: Port<Result>;
  readReceipt?: (draft: Draft) => unknown;
};
function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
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
export function openOnceScheduleActions<Result>({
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
}: Host<Result>) {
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
    preview(intent: unknown, { createdAt }: { createdAt: number }): Card {
      const preview = previewScheduleDraft(intent, { nowMs: createdAt, timeZone });
      if (preview.kind !== 'once' || preview.emailEnabled !== false)
        fail('SCHEDULE_CONFIRM_UNSUPPORTED_DRAFT');
      // A draft ID is immutable in this journal. An edited draft uses a new ID.
      return { preview, definitionRevision: 1, maxLatenessMs };
    },
    execute(draft: Draft) {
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
    rejectionCode(error: unknown) {
      const code = (error as { code?: unknown } | null)?.code;
      return typeof code === 'string' && nativeRejections.has(code) ? code : null;
    },
    ...(readReceipt ? { lookup: readReceipt } : {})
  };
  return createActionConfirmations({ directory, workspaceId, conversationId, clock, adapter });
}

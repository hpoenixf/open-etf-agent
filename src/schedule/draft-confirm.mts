import { createHash } from 'node:crypto';

export type Scope = Readonly<{ workspaceId: string; conversationId: string; draftId: string }>;
export type NativeRequest = Scope &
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
export type Port<Result> = (request: NativeRequest) => Promise<Result>;
export type ConfirmationInput = Readonly<{
  session: { role?: unknown; workspaceId?: unknown } | null | undefined;
  confirmation: unknown;
}>;
type StoredDraft = Partial<
  Record<
    | keyof Scope
    | 'revision'
    | 'kind'
    | 'state'
    | 'emailEnabled'
    | 'question'
    | 'timeZone'
    | 'scheduledAt',
    unknown
  >
>;
type DraftPorts<Result> = Readonly<{
  readDraft(
    key: Scope
  ): PromiseLike<StoredDraft | null | undefined> | StoredDraft | null | undefined;
  confirmOnce: Port<Result>;
  maxLatenessMs: number;
}>;

const keysAre = (value: unknown, keys: string): value is Record<string, unknown> =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.keys(value).sort().join(',') === keys;
const id = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,199}$/.test(value) &&
  !value.includes('://');
function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Run only from the authenticated confirmation action. Drafts are resolved
// from the owner's existing conversation by the host, not supplied as JSON
// fields by the browser or by a model. No scheduler is started here.
export function createOnceScheduleConfirmer<Result>({
  readDraft,
  confirmOnce,
  maxLatenessMs
}: DraftPorts<Result>) {
  if (
    typeof readDraft !== 'function' ||
    typeof confirmOnce !== 'function' ||
    !Number.isSafeInteger(maxLatenessMs) ||
    maxLatenessMs < 1
  )
    fail('SCHEDULE_CONFIRM_CONFIG');
  return async ({ session, confirmation }: ConfirmationInput): Promise<Result> => {
    if (session?.role !== 'owner' || !id(session.workspaceId)) fail('SCHEDULE_CONFIRM_NOT_FOUND');
    if (
      !keysAre(confirmation, 'confirm,conversationId,draftId,revision') ||
      confirmation.confirm !== true ||
      !id(confirmation.conversationId) ||
      !id(confirmation.draftId) ||
      typeof confirmation.revision !== 'number' ||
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

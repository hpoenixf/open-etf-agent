import type { ConfirmationInput } from './draft-confirm.mts';

type Receipt = Readonly<{ runId: string; state: string; scheduledAt: string }>;
type HandlerOptions = {
  trustedOrigin: string;
  resolveSession(
    request: Request
  ): ConfirmationInput['session'] | PromiseLike<ConfirmationInput['session']>;
  confirm(input: ConfirmationInput): PromiseLike<Receipt>;
};
const path = '/api/schedule-management/confirm-once';
const headers = { 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8' };
const json = (status: number, x: unknown, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(x), { status, headers: { ...headers, ...extra } });
const maxBytes = 2048;

async function readConfirmation(request: Request): Promise<unknown> {
  const reader = request.body?.getReader();
  if (!reader) throw new Error('missing body');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0,
    text = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error('oversize body');
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

// The hosting adapter supplies a configured origin, not a forwarded Host
// header, and resolves owner sessions before passing any data to storage.
export function createScheduleConfirmHandler({
  trustedOrigin,
  resolveSession,
  confirm
}: HandlerOptions) {
  if (
    typeof trustedOrigin !== 'string' ||
    new URL(trustedOrigin).origin !== trustedOrigin ||
    !/^https?:\/\//.test(trustedOrigin) ||
    typeof resolveSession !== 'function' ||
    typeof confirm !== 'function'
  )
    throw new TypeError('invalid schedule confirmation host configuration');
  return async (request: Request): Promise<Response | null> => {
    const url = new URL(request.url);
    if (url.pathname !== path) return null;
    let session;
    try {
      session = await resolveSession(request);
    } catch {
      return json(503, { error: 'SCHEDULE_CONFIRM_UNAVAILABLE' });
    }
    if (
      session?.role !== 'owner' ||
      typeof session.workspaceId !== 'string' ||
      !session.workspaceId
    )
      return json(404, { error: 'NOT_FOUND' });
    if (request.method !== 'POST')
      return json(405, { error: 'METHOD_NOT_ALLOWED' }, { allow: 'POST' });
    if (url.search || url.hash || request.headers.get('origin') !== trustedOrigin)
      return json(403, { error: 'SCHEDULE_CONFIRM_ORIGIN' });
    if (
      request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !==
      'application/json'
    )
      return json(415, { error: 'SCHEDULE_CONFIRM_FORMAT' });
    let confirmation;
    try {
      confirmation = await readConfirmation(request);
    } catch {
      return json(400, { error: 'SCHEDULE_CONFIRM_INVALID_BODY' });
    }
    try {
      const { runId, state, scheduledAt } = await confirm({ session, confirmation });
      return json(200, { runId, state, scheduledAt });
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      if (code === 'SCHEDULE_CONFIRM_NOT_FOUND') return json(404, { error: 'NOT_FOUND' });
      if (code === 'SCHEDULE_EXPLICIT_CONFIRMATION_REQUIRED') return json(400, { error: code });
      if (
        code === 'SCHEDULE_CONFIRM_STALE_DRAFT' ||
        code === 'SCHEDULE_CONFIRM_UNSUPPORTED_DRAFT' ||
        code === 'PROJECT_TASK_ALREADY_DEFINED'
      )
        return json(409, { error: code });
      return json(503, { error: 'SCHEDULE_CONFIRM_UNAVAILABLE' });
    }
  };
}

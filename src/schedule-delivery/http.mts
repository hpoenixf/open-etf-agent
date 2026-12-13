type MaybePromise<T> = T | Promise<T>;
type OwnerSession = { role: 'owner'; workspaceId: string };
type WebService = {
  workspaceId: string;
  propose(input: unknown): MaybePromise<unknown>;
  decide(input: unknown): MaybePromise<unknown>;
  list(): MaybePromise<unknown>;
  audit(): MaybePromise<unknown>;
  inspect(id: string): MaybePromise<unknown>;
  history(id: string): MaybePromise<unknown>;
  occurrence(id: string): MaybePromise<unknown>;
  inspectDraft(id: string): MaybePromise<unknown>;
};
type WebHost = {
  trustedOrigin: string;
  resolveSession(request: Request): MaybePromise<unknown>;
  resolveService(session: OwnerSession, request: Request): MaybePromise<WebService>;
};
function isOwnerSession(session: unknown): session is OwnerSession {
  return (
    !!session &&
    typeof session === 'object' &&
    'role' in session &&
    session.role === 'owner' &&
    'workspaceId' in session &&
    typeof session.workspaceId === 'string'
  );
}
const base = '/api/scheduled-delivery';
const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
const json = (status: number, body: unknown, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { ...headers, ...extra } });
async function boundedBody(request: Request): Promise<unknown> {
  const reader = request.body?.getReader();
  if (!reader) throw new Error('body required');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0,
    text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 32_768) throw new Error('large body');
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
// The host supplies authenticated owner sessions and a service bound to their
// workspace/conversation. Neither a browser body nor a model selects that scope.
// Worker ticks and delivery receipts are intentionally separate host operations.
export function createScheduledDeliveryHandler({
  trustedOrigin,
  resolveSession,
  resolveService
}: WebHost) {
  if (
    typeof trustedOrigin !== 'string' ||
    new URL(trustedOrigin).origin !== trustedOrigin ||
    !/^https?:\/\//.test(trustedOrigin) ||
    typeof resolveSession !== 'function' ||
    typeof resolveService !== 'function'
  )
    throw new TypeError('Invalid scheduled delivery host');
  return async (request: Request) => {
    const url = new URL(request.url);
    if (url.pathname !== base && !url.pathname.startsWith(base + '/')) return null;
    let session;
    try {
      session = await resolveSession(request);
    } catch {
      return json(503, { error: 'SCHEDULE_DELIVERY_UNAVAILABLE' });
    }
    if (!isOwnerSession(session)) return json(404, { error: 'NOT_FOUND' });
    if (url.search || url.hash) return json(400, { error: 'SCHEDULE_DELIVERY_URL' });
    const path = url.pathname.slice(base.length),
      mutating = ['/draft', '/decision'].includes(path);
    if ((mutating && request.method !== 'POST') || (!mutating && request.method !== 'GET'))
      return json(405, { error: 'METHOD_NOT_ALLOWED' }, { allow: mutating ? 'POST' : 'GET' });
    if (mutating && request.headers.get('origin') !== trustedOrigin)
      return json(403, { error: 'SCHEDULE_DELIVERY_ORIGIN' });
    if (
      mutating &&
      request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json'
    )
      return json(415, { error: 'SCHEDULE_DELIVERY_FORMAT' });
    try {
      const service = await resolveService(session, request);
      if (service.workspaceId !== session.workspaceId) return json(404, { error: 'NOT_FOUND' });
      if (path === '/draft' || path === '/decision') {
        let input;
        try {
          input = await boundedBody(request);
        } catch {
          return json(400, { error: 'SCHEDULE_DELIVERY_BODY' });
        }
        if (
          path === '/draft' &&
          (!input || Object.keys(input).some((key) => !['id', 'intent', 'ttlMs'].includes(key)))
        )
          return json(400, { error: 'SCHEDULE_DELIVERY_INPUT' });
        return json(
          200,
          await (path === '/draft' ? service.propose(input) : service.decide(input))
        );
      }
      if (path === '/tasks') return json(200, { items: await service.list() });
      if (path === '/audit') return json(200, { items: await service.audit() });
      const match = /^\/(tasks|occurrences|drafts)\/([A-Za-z0-9_.:@-]+)(\/history)?$/.exec(path);
      if (!match) return json(404, { error: 'NOT_FOUND' });
      if (match[3] && match[1] !== 'tasks') return json(404, { error: 'NOT_FOUND' });
      return json(
        200,
        await (match[1] === 'tasks'
          ? match[3]
            ? service.history(match[2])
            : service.inspect(match[2])
          : match[1] === 'occurrences'
            ? service.occurrence(match[2])
            : service.inspectDraft(match[2]))
      );
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
      if (code === 'SCHEDULE_DELIVERY_NOT_FOUND' || code === 'ACTION_DRAFT_NOT_FOUND')
        return json(404, { error: 'NOT_FOUND' });
      if (typeof code === 'string' && /^(?:SCHEDULE_DELIVERY|ACTION)_[A-Z0-9_]+$/.test(code)) {
        const status = /CONFLICT|STALE|EXISTS|CANCELLED|STATE/.test(code)
          ? 409
          : /UNAVAILABLE|DATABASE/.test(code)
            ? 503
            : 400;
        return json(status, { error: code });
      }
      return json(503, { error: 'SCHEDULE_DELIVERY_UNAVAILABLE' });
    }
  };
}

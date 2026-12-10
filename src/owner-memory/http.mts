// Workspace identity is the trusted host's owner-dedicated partition.
import { OWNER_MEMORY_BODY_LIMIT, ownerMemoryId } from './pg.mts';
import type { OwnerMemoryStore } from './pg.mts';
const privateHeaders = {
  'cache-control': 'private, no-store',
  vary: 'Cookie',
  'x-content-type-options': 'nosniff'
};
const error = (status: number, name: string) =>
  Response.json({ error: name }, { status, headers: privateHeaders });
const ok = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: privateHeaders });
const route = /^\/api\/owner\/memories(?:\/([0-9a-f-]{36})(?:\/(source|revisions))?)?$/i;
const allowed = new Set(['GET', 'POST', 'PATCH', 'DELETE']);
// One ASCII byte can take six bytes in a JSON Unicode escape. Reserve a small
// fixed envelope for the admitted fields while enforcing the decoded limit.
export const OWNER_MEMORY_JSON_LIMIT = 6 * OWNER_MEMORY_BODY_LIMIT + 256;
class PayloadTooLarge extends Error {}
async function payload(request: Request): Promise<Record<string, unknown>> {
  const reader = request.body?.getReader();
  if (!reader) throw new TypeError();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > OWNER_MEMORY_JSON_LIMIT) throw new PayloadTooLarge();
      chunks.push(value);
    }
    const value = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
    );
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError();
    return value;
  } catch (e) {
    void reader.cancel().catch(() => {});
    throw e;
  } finally {
    reader.releaseLock();
  }
}
export function createOwnerMemoryHandler({
  trustedOrigin,
  resolveSession,
  store
}: {
  trustedOrigin: string;
  resolveSession: (
    request: Request
  ) =>
    | Promise<{ role: string; workspaceId?: string } | null>
    | { role: string; workspaceId?: string }
    | null;
  store: OwnerMemoryStore;
}) {
  if (
    !/^https?:\/\//.test(trustedOrigin) ||
    new URL(trustedOrigin).origin !== trustedOrigin ||
    typeof resolveSession !== 'function' ||
    !store
  )
    throw new TypeError('Invalid memory route');
  return async (request: Request): Promise<Response | null> => {
    const url = new URL(request.url),
      match = route.exec(url.pathname);
    if (!match) return null;
    if (
      url.origin !== trustedOrigin ||
      (request.headers.has('origin') && request.headers.get('origin') !== trustedOrigin) ||
      ['cross-site', 'same-site'].includes(request.headers.get('sec-fetch-site') ?? '')
    )
      return error(403, 'ORIGIN');
    try {
      const session = await resolveSession(request);
      if (
        session?.role !== 'owner' ||
        typeof session.workspaceId !== 'string' ||
        !session.workspaceId
      )
        return error(404, 'NOT_FOUND');
      if (url.search) return error(400, 'BAD_REQUEST');
      const id = match[1]?.toLowerCase(),
        detail = match[2]?.toLowerCase(),
        method = request.method;
      if (id && !ownerMemoryId(id)) return error(404, 'NOT_FOUND');
      if (
        !allowed.has(method) ||
        (detail && method !== 'GET') ||
        (method !== 'GET' && (method === 'POST') === !!id)
      )
        return error(405, 'METHOD_NOT_ALLOWED');
      const w = session.workspaceId;
      if (method === 'GET') {
        if (!id) return ok({ memories: await store.list(w) });
        if (detail === 'source') {
          const source = await store.source(w, id!);
          return source ? ok(source) : error(404, 'NOT_FOUND');
        }
        if (detail === 'revisions') {
          if (!(await store.get(w, id!))) return error(404, 'NOT_FOUND');
          return ok({ revisions: await store.history(w, id!) });
        }
        const row = await store.get(w, id!);
        return row ? ok(row) : error(404, 'NOT_FOUND');
      }
      if (request.headers.get('origin') !== trustedOrigin) return error(403, 'ORIGIN');
      if (
        request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !==
        'application/json'
      )
        return error(415, 'CONTENT_TYPE');
      let p: Record<string, unknown>;
      try {
        p = await payload(request);
      } catch (e) {
        return e instanceof PayloadTooLarge
          ? error(413, 'INPUT_TOO_LARGE')
          : error(400, 'BAD_REQUEST');
      }
      if (
        Object.hasOwn(p, 'body') &&
        (typeof p.body !== 'string' || Buffer.byteLength(p.body) > OWNER_MEMORY_BODY_LIMIT)
      )
        return error(400, 'BAD_REQUEST');
      const keys = Object.keys(p).sort().join(',');
      if (method === 'POST' && ['body', 'body,enabled'].includes(keys))
        return ok(await store.create(w, p.body, { enabled: p.enabled }), 201);
      if (
        method === 'PATCH' &&
        ['body,version', 'enabled,version', 'body,enabled,version'].includes(keys)
      ) {
        const { version, ...patch } = p;
        const row = await store.edit(w, id!, version, patch);
        return row ? ok(row) : error(409, 'STALE_OR_MISSING');
      }
      if (method === 'DELETE' && keys === 'version')
        return (await store.remove(w, id!, p.version))
          ? new Response(null, { status: 204, headers: privateHeaders })
          : error(409, 'STALE_OR_MISSING');
      return error(400, 'BAD_REQUEST');
    } catch (e) {
      return e instanceof TypeError ? error(400, 'BAD_REQUEST') : error(503, 'MEMORY_UNAVAILABLE');
    }
  };
}

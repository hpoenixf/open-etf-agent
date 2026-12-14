import { errorCode } from './boundary.mts';
import { listSavedResearchResults } from './workbench.mts';

type Owner = Readonly<{ role: string; ownerId: string; workspaceId: string }>;
type Host = Readonly<{
  trustedOrigin: string;
  projectDir: string;
  projectId: string;
  resolveSession(request: Request, projectId: string): Owner | null | Promise<Owner | null>;
}>;

const path = '/api/research-results';
const headers = {
  'cache-control': 'private, no-store',
  'content-type': 'application/json; charset=utf-8',
  'x-content-type-options': 'nosniff',
  vary: 'Cookie'
};
const reply = (status: number, body: unknown, extra?: Record<string, string>) =>
  new Response(JSON.stringify(body), { status, headers: { ...headers, ...extra } });
const scopeId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 128 && value.trim() === value;

// This mount is inert unless a trusted account host supplies a resolver for
// the exact Project and applies that same authorization to report links.
// The origin check alone never grants ownership.
export function createSavedResultsReader(host: Host) {
  return async (request: Request): Promise<Response | null> => {
    const url = new URL(request.url);
    if (url.pathname !== path) return null;
    const denied = () => reply(404, { error: 'NOT_FOUND' });
    const origin = request.headers.get('origin');
    if (
      url.origin !== host.trustedOrigin ||
      (origin !== null && origin !== host.trustedOrigin) ||
      ['same-site', 'cross-site'].includes(request.headers.get('sec-fetch-site') ?? '')
    )
      return denied();
    let session;
    try {
      session = await host.resolveSession(request, host.projectId);
    } catch {
      return denied();
    }
    if (session?.role !== 'owner' || !scopeId(session.ownerId) || !scopeId(session.workspaceId))
      return denied();
    if (request.method !== 'GET')
      return reply(405, { error: 'METHOD_NOT_ALLOWED' }, { allow: 'GET' });
    const parameters = [...url.searchParams.keys()];
    const limit = url.searchParams.get('limit') ?? '20';
    const query = url.searchParams.get('query') ?? '';
    const cursor = url.searchParams.get('cursor');
    if (
      url.hash ||
      url.search.length > 8192 ||
      new Set(parameters).size !== parameters.length ||
      parameters.some((name) => !['limit', 'query', 'cursor'].includes(name)) ||
      !/^(?:[1-9]|1[0-9]|20)$/.test(limit) ||
      query.length > 500 ||
      (cursor !== null && !cursor)
    )
      return reply(400, { error: 'SAVED_RESULTS_INVALID_REQUEST' });
    const scope = {
      projectId: host.projectId,
      workspaceId: session.workspaceId,
      ownerId: session.ownerId
    };
    try {
      const page = await listSavedResearchResults({
        projectDir: host.projectDir,
        scope,
        limit: Number(limit),
        query,
        ...(cursor ? { cursor } : {})
      });
      return reply(200, { ...page, schemaVersion: 'saved-research-results@1' });
    } catch (e) {
      const code = errorCode(e);
      if (['WORKBENCH_CURSOR_SCOPE', 'WORKBENCH_SCOPE_MISMATCH'].includes(code ?? ''))
        return denied();
      if (code === 'WORKBENCH_CURSOR_EXPIRED')
        return reply(410, { error: 'SAVED_RESULTS_CURSOR_EXPIRED' });
      if (code === 'WORKBENCH_CURSOR_INVALID')
        return reply(400, { error: 'SAVED_RESULTS_INVALID_REQUEST' });
      return reply(503, { error: 'SAVED_RESULTS_UNAVAILABLE' });
    }
  };
}

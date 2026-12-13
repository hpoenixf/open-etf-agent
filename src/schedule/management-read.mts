import { scheduleManagementView, type ManagementSources } from './management-view.mts';
type Awaitable<T> = T | PromiseLike<T>;
type Readers = Readonly<{
  resolveSession(
    request: Request
  ): Awaitable<{ role: string; workspaceId?: string } | null | undefined>;
  listOnce(workspaceId: string): Awaitable<ManagementSources['once']>;
  listWatch(workspaceId: string): Awaitable<ManagementSources['watch']>;
}>;

const PATH = '/api/schedule-management';
const headers = { 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8' };
const reply = (status: number, body: unknown, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { ...headers, ...extra } });

// Mount behind the hosted session resolver. Only the resolver, never the
// request body or the supplied URL, can choose the owner workspace.
export function createScheduleManagementReader({ resolveSession, listOnce, listWatch }: Readers) {
  return async (request: Request): Promise<Response | null> => {
    const url = new URL(request.url);
    if (url.pathname !== PATH) return null;
    if (url.search || url.hash) return reply(400, { error: 'SCHEDULE_MANAGEMENT_INVALID_REQUEST' });
    const session = await resolveSession(request);
    if (
      session?.role !== 'owner' ||
      typeof session.workspaceId !== 'string' ||
      !session.workspaceId
    )
      return reply(404, { error: 'NOT_FOUND' });
    if (request.method !== 'GET')
      return reply(405, { error: 'METHOD_NOT_ALLOWED' }, { allow: 'GET' });
    try {
      const [once, watch] = await Promise.all([
        listOnce(session.workspaceId),
        listWatch(session.workspaceId)
      ]);
      return reply(200, scheduleManagementView({ once, watch }));
    } catch {
      // Show an unavailable state. An empty response on store failure would
      // incorrectly tell the owner their active schedules were removed.
      return reply(503, { error: 'SCHEDULE_MANAGEMENT_UNAVAILABLE' });
    }
  };
}

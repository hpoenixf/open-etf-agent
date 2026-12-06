import { scheduleManagementView } from './schedule-management-view.mjs';

const PATH = '/api/schedule-management';
const headers = { 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8' };
const reply = (status, body, extra = {}) =>
  new Response(JSON.stringify(body), { status, headers: { ...headers, ...extra } });

// Mount behind the hosted session resolver. Only the resolver, never the
// request body or the supplied URL, can choose the owner workspace.
export function createScheduleManagementReader({ resolveSession, listOnce, listWatch }) {
  return async (request) => {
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

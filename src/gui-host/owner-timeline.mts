import { sha256 } from '../artifacts/source.mts';
import { readOwnerTimelinePage } from '../conversation/service.mts';

type OwnerScope = Omit<Parameters<typeof readOwnerTimelinePage>[0], 'limit' | 'before'>;
type Key = NonNullable<Parameters<typeof readOwnerTimelinePage>[0]['before']>;
const safeId = /^[A-Za-z0-9_-]{1,48}$/u;
const invalid = { status: 400, body: { error: 'OWNER_TIMELINE_CURSOR_INVALID' } };
const invalidQuery = { status: 400, body: { error: 'OWNER_TIMELINE_QUERY_INVALID' } };
const notFound = { status: 404, body: { error: 'NOT_FOUND' } };
const unavailable = { status: 503, body: { error: 'OWNER_TIMELINE_UNAVAILABLE' } };

export const ownerTimelineScopeHeader = 'x-owner-timeline-workspace';
// A UI consistency binding, never authorization. Only the authenticated
// Project can be the server's expected scope for a timeline read.
export function ownerTimelineScope(projectId: string) {
  return sha256(JSON.stringify(['owner-timeline@1', projectId]));
}

function encode(scope: string, key: Key) {
  return Buffer.from(
    JSON.stringify([1, scope, String(key.written), key.conversationId, key.messageId])
  ).toString('base64url');
}
function decode(raw: string) {
  if (raw.length > 320 || !/^[A-Za-z0-9_-]+$/u.test(raw)) return null;
  try {
    const bytes = Buffer.from(raw, 'base64url');
    if (bytes.toString('base64url') !== raw) return null;
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (
      !Array.isArray(value) ||
      value.length !== 5 ||
      value[0] !== 1 ||
      typeof value[1] !== 'string' ||
      !/^[0-9a-f]{64}$/u.test(value[1]) ||
      typeof value[2] !== 'string' ||
      !/^(?:0|-?[1-9]\d{0,20})$/u.test(value[2]) ||
      typeof value[3] !== 'string' ||
      !safeId.test(value[3]) ||
      typeof value[4] !== 'string' ||
      !safeId.test(value[4])
    )
      return null;
    const key: Key = { written: BigInt(value[2]), conversationId: value[3], messageId: value[4] };
    return encode(value[1], key) === raw ? { scope: value[1], key } : null;
  } catch {
    return null;
  }
}

// Only the authenticated mount passes the already resolved workspace. A cursor
// selects a position in that workspace, never an account, project, or permission.
export async function readOwnerTimeline(target: string, owner: OwnerScope) {
  if (target.length > 1024) return invalidQuery;
  const question = target.indexOf('?');
  const query = new URLSearchParams(question === -1 ? '' : target.slice(question + 1));
  if (
    [...query.keys()].some((key) => key !== 'limit' && key !== 'cursor') ||
    query.getAll('limit').length > 1 ||
    query.getAll('cursor').length > 1
  )
    return invalidQuery;
  const rawLimit = query.get('limit');
  if (rawLimit !== null && !/^(?:[1-9]|[1-4][0-9]|50)$/u.test(rawLimit)) return invalidQuery;
  const raw = query.get('cursor');
  const limit = rawLimit === null ? 20 : Number(rawLimit);
  const scope = ownerTimelineScope(owner.projectId);
  const cursor = raw === null ? null : decode(raw);
  if (raw !== null && !cursor) return invalid;
  if (cursor && cursor.scope !== scope) return notFound;
  try {
    const { items, next } = await readOwnerTimelinePage({ ...owner, limit, before: cursor?.key });
    return { status: 200, body: { items, nextCursor: next ? encode(scope, next) : null } };
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code === 'OWNER_TIMELINE_CURSOR_NOT_FOUND') return notFound;
    if (code === 'OWNER_TIMELINE_SCAN_LIMIT')
      return { status: 503, body: { error: 'OWNER_TIMELINE_SCAN_LIMIT' } };
    return unavailable;
  }
}

import {
  getRecommendationBatch,
  readRecommendationRef,
  readScheduleRecommendation,
  validBatchId,
  validCardId,
  type Card,
  type RecommendationRef,
  type Store,
  type Scope
} from './engine.mts';
const path = '/api/home-recommendations';
const reply = (status: number, body: unknown) =>
  Response.json(body, {
    status,
    headers: {
      'cache-control': 'private, no-store',
      vary: 'Cookie',
      'x-content-type-options': 'nosniff'
    }
  });
async function smallJson(req: Request): Promise<unknown> {
  const reader = req.body?.getReader();
  if (!reader) throw new Error('empty');
  let n = 0;
  const parts: Uint8Array[] = [];
  try {
    for (;;) {
      const x = await reader.read();
      if (x.done) break;
      n += x.value.byteLength;
      if (n > 512) {
        void reader.cancel();
        throw new Error('oversize');
      }
      parts.push(x.value);
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts)));
  } finally {
    reader.releaseLock();
  }
}
export type Receipt =
  | { kind: 'chat'; conversationId: string; messageId: string; runId: string }
  | { kind: 'schedule'; watchId: string };
export type VerifyReceipt = (value: {
  scope: Scope;
  ref: RecommendationRef;
  card: Card;
  receipt: Receipt;
}) => Promise<boolean>;
const routeId = /^[A-Za-z0-9_-]{1,48}$/;
export function readHomeReceipt(value: unknown): Receipt | null {
  if (!value || typeof value !== 'object' || !('kind' in value)) return null;
  if (
    value.kind === 'schedule' &&
    Object.keys(value).sort().join(',') === 'kind,watchId' &&
    'watchId' in value &&
    typeof value.watchId === 'string' &&
    /^w[a-f0-9]{24}$/.test(value.watchId)
  )
    return { kind: 'schedule', watchId: value.watchId };
  if (
    value.kind === 'chat' &&
    Object.keys(value).sort().join(',') === 'conversationId,kind,messageId,runId' &&
    'conversationId' in value &&
    typeof value.conversationId === 'string' &&
    routeId.test(value.conversationId) &&
    'messageId' in value &&
    typeof value.messageId === 'string' &&
    /^m[a-f0-9]{24}$/.test(value.messageId) &&
    'runId' in value &&
    typeof value.runId === 'string' &&
    /^conversation-[a-f0-9]{40}$/.test(value.runId)
  )
    return {
      kind: 'chat',
      conversationId: value.conversationId,
      messageId: value.messageId,
      runId: value.runId
    };
  return null;
}
export function createHomeRecommendationHandler(opts: {
  store: Store;
  trustedOrigin: string;
  resolveSession: (request: Request) => Promise<(Scope & { role: string }) | null>;
}) {
  if (
    new URL(opts.trustedOrigin).origin !== opts.trustedOrigin ||
    !/^https?:\/\//u.test(opts.trustedOrigin)
  )
    throw new TypeError('invalid origin');
  return async function handle(
    req: Request,
    verifyReceipt?: VerifyReceipt
  ): Promise<Response | null> {
    const url = new URL(req.url);
    const consume = url.pathname === path + '/consume';
    if (url.pathname !== path && !consume) return null;
    if (
      url.origin !== opts.trustedOrigin ||
      (req.headers.get('origin') !== null && req.headers.get('origin') !== opts.trustedOrigin) ||
      ['cross-site', 'same-site'].includes(req.headers.get('sec-fetch-site') ?? '')
    )
      return reply(403, { error: 'ORIGIN_DENIED' });
    try {
      const session = await opts.resolveSession(req);
      if (session?.role !== 'owner' || !session.ownerId || !session.workspaceId)
        return reply(404, { error: 'NOT_FOUND' });
      const scope = { ownerId: session.ownerId, workspaceId: session.workspaceId };
      if (req.method !== (consume ? 'POST' : 'GET'))
        return reply(405, { error: 'METHOD_NOT_ALLOWED' });
      if (!consume) {
        if (
          [...url.searchParams.keys()].some((k) => k !== 'batchId') ||
          url.searchParams.getAll('batchId').length > 1
        )
          return reply(400, { error: 'INVALID_REQUEST' });
        const id = url.searchParams.get('batchId');
        if (id !== null && !validBatchId(id)) return reply(400, { error: 'INVALID_BATCH' });
        const value = await getRecommendationBatch(opts.store, scope, id ?? undefined);
        return value ? reply(200, value) : reply(404, { error: 'NOT_FOUND' });
      }
      if (url.search || req.headers.get('origin') !== opts.trustedOrigin)
        return reply(403, { error: 'ORIGIN_DENIED' });
      if (req.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json')
        return reply(415, { error: 'JSON_REQUIRED' });
      let value: unknown;
      try {
        value = await smallJson(req);
      } catch {
        return reply(400, { error: 'INVALID_REQUEST' });
      }
      if (
        !value ||
        typeof value !== 'object' ||
        Object.keys(value).sort().join(',') !== 'batchId,id,receipt' ||
        !('batchId' in value) ||
        !('id' in value) ||
        !('receipt' in value) ||
        !validBatchId(value.batchId) ||
        !validCardId(value.id)
      )
        return reply(400, { error: 'INVALID_REQUEST' });
      const receipt = readHomeReceipt(value.receipt);
      if (!receipt) return reply(400, { error: 'INVALID_RECEIPT' });
      const ref = { batchId: value.batchId, id: value.id };
      const card = (await opts.store.read(scope))
        .find((batch) => batch.batchId === ref.batchId)
        ?.items.find((item) => item.id === ref.id);
      if (!card) return reply(404, { error: 'NOT_FOUND' });
      if (
        !verifyReceipt ||
        card.action !== receipt.kind ||
        !(await verifyReceipt({ scope, ref, card, receipt }))
      )
        return reply(409, { error: 'HOME_ACTION_UNCONFIRMED' });
      return (await opts.store.consume(scope, ref.batchId, ref.id))
        ? reply(200, { consumed: true })
        : reply(404, { error: 'NOT_FOUND' });
    } catch {
      return reply(503, { error: 'HOME_RECOMMENDATIONS_UNAVAILABLE' });
    }
  };
}

/** Resolve the selected Watch snapshot from the stored owner batch; never accept
 * a plan, a digest, or a workspace from the browser. Mounted by the authenticated host. */
export function createHomeScheduleLookup(opts: {
  store: Pick<Store, 'read'>;
  resolveSession: (request: Request) => Promise<(Scope & { role: string }) | null>;
}) {
  return async (request: Request, input: unknown, question: string): Promise<string | null> => {
    const ref = readRecommendationRef(input);
    if (!ref) return null;
    const session = await opts.resolveSession(request);
    if (session?.role !== 'owner' || !session.ownerId || !session.workspaceId) return null;
    const scope = { ownerId: session.ownerId, workspaceId: session.workspaceId };
    return readScheduleRecommendation(opts.store, scope, ref, question);
  };
}

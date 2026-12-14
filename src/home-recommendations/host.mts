import { createHash } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { inspectConversationMessage, readConversationInput } from '../conversation/service.mts';
import {
  readRecommendationRef,
  type RecommendationRef,
  type Scope,
  type Store
} from './engine.mts';
import {
  createHomeRecommendationHandler,
  createHomeScheduleLookup,
  type VerifyReceipt
} from './http.mts';
import type { WatchSnapshot } from '../schedule/daily-watch.mts';

export type HomeOptions = {
  store: Store;
  // The trusted Web host verifies account access to this exact Project.
  resolveSession: (
    request: Request,
    projectId: string
  ) => Promise<(Scope & { role: string }) | null>;
};
function actionId(ref: RecommendationRef, projectId: string, conversationId?: string) {
  const parts = conversationId
    ? ['home-chat@1', projectId, ref.batchId, ref.id, conversationId]
    : ['home-watch@1', projectId, ref.batchId, ref.id];
  return (
    (conversationId ? 'm' : 'w') +
    createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24)
  );
}
function request(req: IncomingMessage, origin: string, body?: Buffer) {
  const headers = new Headers();
  for (const [name, values] of Object.entries(req.headers))
    for (const value of Array.isArray(values) ? values : [values])
      if (value !== undefined) headers.append(name, value);
  return new Request(new URL(req.url!, origin), {
    method: req.method,
    headers,
    body: body?.toString('utf8')
  });
}

export function bindHome(
  options: HomeOptions,
  projectId: string,
  projectDir: string,
  daily: { scheduleSnapshot(): WatchSnapshot | Promise<WatchSnapshot> }
) {
  const resolveSession = (r: Request) => options.resolveSession(r, projectId);
  const lookup = createHomeScheduleLookup({ store: options.store, resolveSession });
  const verify: VerifyReceipt = async ({ ref, card, receipt }) => {
    if (receipt.kind === 'schedule')
      return (
        receipt.watchId === actionId(ref, projectId) &&
        (await daily.scheduleSnapshot()).schedules.some(
          (row) => row.id === receipt.watchId && row.question === card.prompt
        )
      );
    const { conversationId, messageId, runId } = receipt;
    if (messageId !== actionId(ref, projectId, conversationId)) return false;
    const binding = { projectDir, conversationId, messageId };
    const turn = await inspectConversationMessage(binding).catch(() => null);
    if (!turn || turn.runId !== runId || !['active', 'completed'].includes(turn.status))
      return false;
    const input = await readConversationInput(binding);
    return input.text === card.prompt && input.sourceManifestSha256 === null;
  };
  return {
    async available(req: IncomingMessage, origin: string) {
      try {
        if (['cross-site', 'same-site'].includes(req.headers['sec-fetch-site']?.toString() ?? ''))
          return false;
        const session = await resolveSession(request(req, origin));
        return session?.role === 'owner' && !!session.ownerId && !!session.workspaceId;
      } catch {
        return false;
      }
    },
    async handle(req: IncomingMessage, origin: string, body?: Buffer) {
      const handle = createHomeRecommendationHandler({
        store: options.store,
        trustedOrigin: origin,
        resolveSession
      });
      return handle(request(req, origin, body), verify);
    },
    async guard(req: IncomingMessage, origin: string, input: Record<string, unknown>) {
      const ref = readRecommendationRef(input.homeRecommendation);
      if (
        !ref ||
        input.requestId !== actionId(ref, projectId) ||
        typeof input.question !== 'string'
      )
        return null;
      const expectedHash = await lookup(request(req, origin), ref, input.question);
      // Null means replay-only: an exact same-card retry can return the durable
      // Watch; a new insert fails closed under the native ledger lock.
      return { expectedHash };
    }
  };
}

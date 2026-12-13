import { createOwnerPortfolioTool } from './statement.mts';
import type { IncomingMessage, ServerResponse } from 'node:http';

interface ResolvedSession {
  kind: string;
  portfolioAccess?: boolean;
}
interface OwnerPortfolioHttpOptions {
  resolveSession: (
    request: IncomingMessage
  ) => ResolvedSession | null | undefined | Promise<ResolvedSession | null | undefined>;
  snapshotFile: string;
  origin: string;
  now?: () => number;
  maxAgeDays?: number;
}

const route = '/api/owner/portfolio/overview';

function reply(res: ServerResponse, status: number, value: unknown) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store, private',
    vary: 'Cookie',
    'x-content-type-options': 'nosniff',
    'cross-origin-resource-policy': 'same-origin'
  });
  res.end(JSON.stringify(value));
}

// Install behind the real host session resolver. The resolver must use
// authenticated server state and the intended workspace, not role headers.
export function createOwnerPortfolioHttp({
  resolveSession,
  snapshotFile,
  origin,
  now,
  maxAgeDays
}: OwnerPortfolioHttpOptions) {
  if (
    typeof resolveSession !== 'function' ||
    typeof origin !== 'string' ||
    new URL(origin).origin !== origin ||
    !origin.startsWith('https:')
  )
    throw new TypeError('Trusted session resolver and origin required');
  const read = createOwnerPortfolioTool<IncomingMessage>({
    authorize: async (req) => {
      const session = await resolveSession(req);
      return session?.kind === 'owner' && session?.portfolioAccess === true ? 'owner' : null;
    },
    snapshotFile,
    now,
    maxAgeDays
  });
  return async function ownerPortfolioHttp(req: IncomingMessage, res: ServerResponse) {
    if (req.url?.split('?')[0] !== route) return false;
    if (req.url !== route) {
      reply(res, 400, { status: 'invalid-request' });
      return true;
    }
    if (req.method !== 'GET') {
      res.setHeader('allow', 'GET');
      reply(res, 405, { status: 'invalid-request' });
      return true;
    }
    if (
      (req.headers.origin !== undefined && req.headers.origin !== origin) ||
      (req.headers['sec-fetch-site'] !== undefined &&
        req.headers['sec-fetch-site'] !== 'same-origin' &&
        req.headers['sec-fetch-site'] !== 'none')
    ) {
      reply(res, 403, { status: 'denied' });
      return true;
    }
    const value = await read(req);
    reply(res, value.status === 'denied' ? 403 : value.status === 'unavailable' ? 503 : 200, value);
    return true;
  };
}

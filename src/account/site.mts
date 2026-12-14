import {
  createServer,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type ServerResponse
} from 'node:http';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { createLocalGuiWorkspace } from '../gui-server.mjs';
import { ensureSafeDirectory, safeDirectory } from '../storage-files.mjs';

export interface AccountSession {
  user: { id: string };
}

export interface AccountAuth {
  handler(request: Request): Promise<Response>;
  getSession(headers: Headers): Promise<AccountSession | null>;
}

export interface AccountSiteOptions {
  origin: string;
  projectRoot: string;
  auth: AccountAuth;
  port?: number;
  maxWorkspaces?: number;
  // Trusted caller may replace lazy fixture creation with an exact, locked set
  // of already-mounted Workspaces indexed by accountProjectBasename(subject).
  preparedWorkspaces?: ReadonlyMap<string, Awaited<ReturnType<typeof createLocalGuiWorkspace>>>;
}

type AuthAction = 'sign-in' | 'sign-out';
type ReplyOptions = { method?: string; headers?: OutgoingHttpHeaders };
type PendingWorkspace = ReturnType<typeof createLocalGuiWorkspace>;

function hasHttpError(value: unknown): value is { status: number; code: string } {
  return (
    !!value &&
    typeof value === 'object' &&
    'status' in value &&
    typeof value.status === 'number' &&
    'code' in value &&
    typeof value.code === 'string'
  );
}
const cleanHeaders = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
  'cross-origin-resource-policy': 'same-origin'
};
const SESSION_COOKIE = '__Secure-open-etf-account.session_token';
const allowedAuth = new Map<string, AuthAction>([
  ['/api/auth/sign-in/email', 'sign-in'],
  ['/api/auth/sign-out', 'sign-out']
]);
const identityHint =
  /^(?:x-(?:open-|agent-|verified-)?(?:user-id|tenant-id|scope-id|identity|scope)|authorization)$/i;
const identityQuery = new Set([
  'userId',
  'tenantId',
  'scopeId',
  'scope',
  'verifiedIdentity',
  'projectDir'
]);
const err = (status: number, code: string) => Object.assign(new Error(code), { status, code });

export function canonicalAccountOrigin(value: string) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw err(400, 'ACCOUNT_ORIGIN_CONFIG');
  }
  if (
    url.protocol !== 'https:' ||
    url.origin !== value ||
    !url.hostname ||
    url.username ||
    url.password ||
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  )
    throw err(400, 'ACCOUNT_ORIGIN_CONFIG');
  return url;
}
export function accountProjectBasename(subject: string) {
  if (typeof subject !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(subject))
    throw err(503, 'ACCOUNT_SUBJECT_UNAVAILABLE');
  return (
    'u-' + createHash('sha256').update('open-etf-account-project@1\0').update(subject).digest('hex')
  );
}
function json(
  res: ServerResponse,
  status: number,
  value: unknown,
  { method = 'GET', headers = {} }: ReplyOptions = {}
) {
  const bytes = Buffer.from(JSON.stringify(value));
  res.writeHead(status, {
    ...cleanHeaders,
    'content-type': 'application/json; charset=utf-8',
    'content-length': bytes.length,
    ...headers
  });
  res.end(method === 'HEAD' ? undefined : bytes);
}
function countHeaders(req: IncomingMessage, name: string) {
  return req.rawHeaders.reduce(
    (n, value, i) => (i % 2 === 0 && value.toLowerCase() === name ? n + 1 : n),
    0
  );
}
function checkRequest(req: IncomingMessage, canonical: URL) {
  if (
    countHeaders(req, 'host') !== 1 ||
    req.headers.host !== canonical.host ||
    countHeaders(req, 'origin') > 1 ||
    (req.headers.origin && req.headers.origin !== canonical.origin)
  )
    throw err(403, 'ACCOUNT_ORIGIN_REQUIRED');
  if (!req.method || !['GET', 'HEAD', 'POST'].includes(req.method))
    throw err(405, 'ACCOUNT_METHOD');
  if (
    req.method === 'POST' &&
    (req.headers.origin !== canonical.origin || req.headers['sec-fetch-site'] === 'cross-site')
  )
    throw err(403, 'ACCOUNT_ORIGIN_REQUIRED');
  // Reject absolute-form, backslash canonicalization, encoded or dot paths
  // before authorization dispatch. Routing accepts no client identity hint.
  if (
    typeof req.url !== 'string' ||
    !req.url.startsWith('/') ||
    req.url.startsWith('//') ||
    /[\\%\0]/.test(req.url.split('?')[0]) ||
    req.url
      .split('?')[0]
      .split('/')
      .some((part) => part === '.' || part === '..')
  )
    throw err(400, 'ACCOUNT_PATH');
  const url = new URL(req.url, canonical);
  if (
    Object.keys(req.headers).some((k) => identityHint.test(k)) ||
    [...url.searchParams.keys()].some((k) => identityQuery.has(k))
  )
    throw err(400, 'ACCOUNT_IDENTITY_OVERRIDE');
  return url;
}
async function authBody(req: IncomingMessage, action: AuthAction) {
  if (
    req.headers['content-type']?.split(';')[0] !== 'application/json' ||
    req.headers['content-encoding'] !== undefined
  )
    throw err(415, 'ACCOUNT_JSON_REQUIRED');
  if (Number(req.headers['content-length']) > 4096) throw err(413, 'ACCOUNT_INPUT_LIMIT');
  const pieces: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 4096) throw err(413, 'ACCOUNT_INPUT_LIMIT');
    pieces.push(chunk);
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(pieces)));
  } catch {
    throw err(400, 'ACCOUNT_INPUT');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw err(400, 'ACCOUNT_INPUT');
  const keys = Object.keys(value).sort().join(',');
  if (action === 'sign-out') {
    if (keys !== '') throw err(400, 'ACCOUNT_INPUT');
    return '{}';
  }
  if (
    keys !== 'email,password' ||
    !('email' in value) ||
    typeof value.email !== 'string' ||
    !value.email ||
    value.email.length > 254 ||
    !('password' in value) ||
    typeof value.password !== 'string' ||
    !value.password ||
    value.password.length > 128
  )
    throw err(400, 'ACCOUNT_INPUT');
  return JSON.stringify({ email: value.email, password: value.password, rememberMe: false });
}
function authHeaders(req: IncomingMessage, canonical: URL) {
  const headers = new Headers({
    origin: canonical.origin,
    'content-type': 'application/json',
    'x-open-account-ip': '127.0.0.1'
  });
  if (typeof req.headers['sec-fetch-site'] === 'string')
    headers.set('sec-fetch-site', req.headers['sec-fetch-site']);
  // Do not trust forwarded client IP from peer. A distinct local admission
  // gate can later populate per-IP rate limits from a verified proxy boundary.
  return headers;
}
function sessionHeaders(req: IncomingMessage) {
  const values =
    typeof req.headers.cookie === 'string'
      ? req.headers.cookie
          .split(';')
          .map((v) => v.trim())
          .filter((v) => v.startsWith(SESSION_COOKIE + '='))
      : [];
  if (values.length > 1) throw err(400, 'ACCOUNT_COOKIE_AMBIGUOUS');
  return new Headers(values.length === 1 ? { cookie: values[0] } : {});
}
function verifyCookieAttributes(cookies: readonly string[]) {
  for (const cookie of cookies)
    if (
      !/;\s*Secure(?:;|$)/i.test(cookie) ||
      !/;\s*HttpOnly(?:;|$)/i.test(cookie) ||
      !/;\s*SameSite=Strict(?:;|$)/i.test(cookie) ||
      !/;\s*Path=\/(?:;|$)/i.test(cookie) ||
      /;\s*Domain=/i.test(cookie)
    )
      throw err(503, 'ACCOUNT_COOKIE_POLICY');
}
const loginAssets = new Map<string, [string, string]>([
  ['/account/login', ['login.html', 'text/html']],
  ['/account/', ['login.html', 'text/html']],
  ['/account', ['login.html', 'text/html']],
  ['/account/login.mjs', ['login.mjs', 'text/javascript']]
]);
export async function startAccountSite(options: AccountSiteOptions) {
  const canonical = canonicalAccountOrigin(options?.origin);
  const { projectRoot, auth, port = 0, maxWorkspaces = 6, preparedWorkspaces } = options;
  if (
    !Number.isInteger(port) ||
    port < 0 ||
    port > 65535 ||
    !Number.isInteger(maxWorkspaces) ||
    maxWorkspaces < 1 ||
    maxWorkspaces > 16 ||
    !auth ||
    typeof auth.handler !== 'function' ||
    typeof auth.getSession !== 'function'
  )
    throw err(400, 'ACCOUNT_SITE_CONFIG');
  if (preparedWorkspaces === undefined) await ensureSafeDirectory(projectRoot);
  const root = await safeDirectory(projectRoot),
    bySubject = new Map<string, PendingWorkspace>(),
    assets = new Map<string, [Buffer, string]>();
  if (preparedWorkspaces !== undefined) {
    if (preparedWorkspaces.size < 1 || preparedWorkspaces.size > maxWorkspaces)
      throw err(400, 'ACCOUNT_SITE_CONFIG');
    for (const [key, bound] of preparedWorkspaces) {
      if (
        !/^u-[a-f0-9]{64}$/.test(key) ||
        typeof bound.handle !== 'function' ||
        typeof bound.close !== 'function'
      )
        throw err(400, 'ACCOUNT_SITE_CONFIG');
      bySubject.set(key, Promise.resolve(bound));
    }
  }
  function accountAllowed(subject: string) {
    const key = accountProjectBasename(subject);
    return preparedWorkspaces === undefined || bySubject.has(key);
  }
  for (const [route, [file, type]] of loginAssets)
    assets.set(route, [await readFile(new URL('../account-ui/' + file, import.meta.url)), type]);
  let closing: Promise<void> | undefined;
  async function workspace(subject: string) {
    if (closing) throw err(503, 'ACCOUNT_SITE_CLOSING');
    const key = accountProjectBasename(subject);
    const existing = bySubject.get(key);
    if (existing) return existing;
    if (preparedWorkspaces !== undefined) throw err(401, 'ACCOUNT_REQUIRED');

    if (bySubject.size >= maxWorkspaces) throw err(503, 'ACCOUNT_WORKSPACE_CAPACITY');
    // Select only the authenticated subject's deterministic directory. Do
    // not propagate deployment provider credentials or a live task config.
    const path = join(root, key);
    const pending = ensureSafeDirectory(path).then((projectDir: string) => {
      const options = { projectDir, origin: canonical.origin, env: Object.freeze({}) };
      return createLocalGuiWorkspace(options);
    });
    bySubject.set(key, pending);
    pending.catch(() => {
      if (bySubject.get(key) === pending) bySubject.delete(key);
    });
    return pending;
  }
  async function handle(req: IncomingMessage, res: ServerResponse) {
    try {
      if (closing) throw err(503, 'ACCOUNT_SITE_CLOSING');
      const url = checkRequest(req, canonical);
      const asset = assets.get(url.pathname);
      if (asset && req.method !== 'POST' && !url.search) {
        const [bytes, type] = asset;
        res.writeHead(200, {
          ...cleanHeaders,
          'content-type': type + '; charset=utf-8',
          'content-length': bytes.length
        });
        res.end(req.method === 'HEAD' ? undefined : bytes);
        return;
      }
      const action = allowedAuth.get(url.pathname);
      if (action && req.method === 'POST' && !url.search) {
        const chosen = sessionHeaders(req);
        const headers = authHeaders(req, canonical);
        headers.delete('cookie');
        const presented = chosen.get('cookie');
        if (presented !== null) headers.set('cookie', presented);
        const response = await auth.handler(
          new Request(url, { method: 'POST', headers, body: await authBody(req, action) })
        );
        const cookies = response.headers.getSetCookie();
        const issued = cookies.find((c) => c.startsWith(SESSION_COOKIE + '='));
        verifyCookieAttributes(cookies);
        if (!response.ok) {
          throw err(
            response.status === 429 ? 429 : 401,
            response.status === 429 ? 'ACCOUNT_THROTTLED' : 'ACCOUNT_SIGN_IN_FAILED'
          );
        }
        if (!issued) throw err(503, 'ACCOUNT_COOKIE_POLICY');
        // Never expose the library's session token, error details, profile or
        // redirect values to JavaScript; return only status and secured cookie.
        if (action === 'sign-in') {
          const signed = issued.split(';')[0];
          let fresh;
          try {
            fresh = await auth.getSession(new Headers({ cookie: signed }));
          } catch {
            throw err(503, 'ACCOUNT_SESSION_UNAVAILABLE');
          }
          if (!fresh?.user?.id) throw err(503, 'ACCOUNT_SESSION_UNAVAILABLE');
          if (!accountAllowed(fresh.user.id)) throw err(401, 'ACCOUNT_SIGN_IN_FAILED');
        }
        if (action === 'sign-out') {
          // Upstream can return success after logging a delete error. Confirm
          // the exact previously presented cookie no longer resolves on disk.
          let old;
          try {
            old = await auth.getSession(chosen);
          } catch {
            throw err(503, 'ACCOUNT_REVOCATION_UNVERIFIED');
          }
          if (old?.user?.id) throw err(503, 'ACCOUNT_REVOCATION_UNVERIFIED');
        }
        json(
          res,
          200,
          { status: action === 'sign-in' ? 'signed-in' : 'signed-out' },
          { method: req.method, headers: { 'set-cookie': cookies } }
        );
        return;
      }
      if (url.pathname.startsWith('/api/auth/') || url.pathname === '/api/auth')
        throw err(404, 'ACCOUNT_AUTH_ROUTE_DISABLED');
      const chosen = sessionHeaders(req);
      let session;
      try {
        session = await auth.getSession(chosen);
      } catch {
        throw err(503, 'ACCOUNT_SESSION_UNAVAILABLE');
      }
      if (preparedWorkspaces !== undefined && session?.user?.id && !accountAllowed(session.user.id))
        session = null;
      if (url.pathname === '/api/account/status' && req.method === 'GET' && !url.search) {
        json(res, 200, { authenticated: !!session?.user?.id });
        return;
      }
      if (!session?.user?.id) {
        if (req.method !== 'POST' && url.pathname === '/' && !url.search) {
          res.writeHead(303, { ...cleanHeaders, location: '/account/login' });
          res.end();
          return;
        }
        throw err(401, 'ACCOUNT_REQUIRED');
      }
      const selected = await workspace(session.user.id);
      return await selected.handle(req, res);
    } catch (e) {
      if (!res.headersSent && !res.destroyed) {
        const known = hasHttpError(e);
        json(
          res,
          known ? e.status : 503,
          { error: known ? e.code : 'ACCOUNT_SERVICE_UNAVAILABLE' },
          { method: req.method }
        );
      } else if (!res.writableEnded) res.destroy();
    }
  }
  const server = createServer({ maxHeaderSize: 8192 }, handle);
  server.requestTimeout = 10000;
  server.headersTimeout = 8000;
  server.keepAliveTimeout = 5000;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw err(503, 'ACCOUNT_SERVICE_UNAVAILABLE');
  return Object.freeze({
    port: address.port,
    origin: canonical.origin,
    async close() {
      if (!closing) {
        // Stop admission first; let completion release exactly the selected workspaces.
        const stopped = new Promise<void>((resolve, reject) =>
          server.close((e) => (e ? reject(e) : resolve()))
        );
        closing = Promise.all([
          stopped,
          ...[...bySubject.values()].map((p) =>
            p.then(
              (w) => w.close(),
              () => {}
            )
          )
        ]).then(() => undefined);
      }
      await closing;
    }
  });
}

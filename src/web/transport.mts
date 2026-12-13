import dns from 'node:dns';
import {
  PLATFORM_PROFILE,
  prepareWebNetworkProfile,
  readPreparedWebNetworkProfile,
  platformPinnedTransport,
  createPlatformResolver
} from '../web-platform-profile.mjs';
import https from 'node:https';
import { createHash } from 'node:crypto';
import robotsParser from 'robots-parser';
import {
  WEB_LIMITS,
  WEB_USER_AGENT,
  normalizeWebUrl,
  publicAddresses,
  webLimits,
  webFailure,
  forwardWebAcquisitionAbort,
  boundedRobotsText,
  normalizeRobotsOctets
} from '../web-policy.mjs';
import { LINKED_PDF_LIMITS } from '../pdf-parse-limits.mjs';
import { extractWebText } from '../web-extraction.mjs';
export { prepareWebNetworkProfile } from '../web-platform-profile.mjs';
export { WEB_LIMITS, WEB_USER_AGENT, normalizeWebUrl } from '../web-policy.mjs';
import type { ClientRequest, IncomingMessage } from 'node:http';
import type { WebLimits, PublicAddress, WebDispatchState } from './policy.mts';
import type {
  DnsObservation,
  PreparedProfile,
  PlatformConfig,
  NetworkProfile
} from './platform-profile.mts';
import type { LocalTimeoutClose, WebTransportRecord } from './acquisition-records.mts';
type State = {
  requests: number;
  responses: number;
  receivedBytes: number;
  proxyConnectionAttempts: number;
  remainingBytes: number;
};
type Headers = Record<string, string>;
type RobotsRules = { isAllowed(url: string, agent: string): boolean | undefined };
// The CommonJS entry exports the parser directly; NodeNext sees its declaration as a namespace.
function isParser(value: unknown): value is (url: string, text: string) => RobotsRules {
  return typeof value === 'function';
}
type Proof = false | LocalTimeoutClose;
type ByteResponse = {
  url: string;
  status: number;
  contentType: string | null;
  location: string | null;
  body: Buffer;
};
type WebError = {
  code: string;
  requestCount?: number;
  responseCount?: number;
  receivedBytes?: number;
  proxyConnectionAttempts?: number;
  dispatchState?: WebDispatchState;
  automaticReplayAllowed?: boolean;
};
function isWebError(value: unknown): value is WebError {
  return (
    typeof value === 'object' &&
    value !== null &&
    'code' in value &&
    typeof value.code === 'string' &&
    value.code.startsWith('WEB_')
  );
}
export type WebPdfOptions = {
  url: string;
  signal?: AbortSignal;
  networkProfile?: NetworkProfile;
  preparedNetworkProfile?: PreparedProfile;
  recordLocalTimeoutClose?: boolean;
  classifyTemporaryHttp?: boolean;
};
export type WebPageOptions = WebPdfOptions & {
  allowedUrls: readonly string[];
  limits?: Partial<WebLimits>;
};
export type DocumentObservation = Pick<
  WebTransportRecord,
  'requestedUrl' | 'finalUrl' | 'redirects' | 'robots' | 'requestCount'
> & {
  body: Buffer;
  fetchedAt: string;
  contentType: string;
  networkProfile: NetworkProfile;
  dnsObservations: DnsObservation[];
  proxyConnectionAttempts: number;
  receivedBytes: number;
};
export type PageObservation = DocumentObservation & ReturnType<typeof extractWebText>;
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const locallyClosedOriginalTimeouts = new WeakMap<object, LocalTimeoutClose>();
export const originalDirectGetTimeoutProof = (error: unknown) =>
  typeof error === 'object' && error !== null
    ? locallyClosedOriginalTimeouts.get(error)
    : undefined;
const CLOSE_GRACE_MS = 250;
const redirectCodes = new Set([301, 302, 303, 307, 308]);
const aborted = (signal: AbortSignal) => {
  if (signal.aborted) throw signal.reason;
};
function resolveAddress(hostname: string, signal: AbortSignal, timeoutMs: number) {
  return new Promise<PublicAddress>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => done(webFailure('WEB_DNS_TIMEOUT')), timeoutMs);
    const abort = () => done(signal.reason);
    function done(error: unknown, value?: PublicAddress) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      error ? reject(error) : resolve(value!);
    }
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) {
      abort();
      return;
    }
    // The OS lookup may complete after cancellation; its result is then ignored.
    // No HTTP dispatch occurs before successful complete-address validation.
    dns.lookup(hostname, { all: true, verbatim: true }, (error, records) => {
      if (error) {
        done(webFailure('WEB_DNS_UNAVAILABLE'));
        return;
      }
      try {
        done(null, publicAddresses(records)[0]);
      } catch (error) {
        done(error);
      }
    });
  });
}
function requestBytes(
  url: URL,
  address: PublicAddress,
  signal: AbortSignal,
  maximum: number,
  state: State,
  platformConfig: PlatformConfig | null,
  extraHeaders: Headers = {},
  proveClose: Proof = false
) {
  return new Promise<ByteResponse>((resolve, reject) => {
    let request: ClientRequest | undefined,
      response: IncomingMessage | undefined,
      transport: ReturnType<typeof platformPinnedTransport> | null | undefined,
      settled = false,
      closing = false,
      ended = false;
    const chunks: Buffer[] = [];
    let bytes = 0;
    const done = (error: unknown, value?: ByteResponse) => {
      if (settled || closing) return;
      settled = true;
      signal.removeEventListener('abort', abort);
      state.proxyConnectionAttempts += transport?.connectionAttempts ?? 0;
      transport?.dispose();
      if (error) {
        response?.destroy();
        if (!request?.destroyed) request?.destroy();
        reject(error);
      } else resolve(value!);
    };
    const abort = () => {
      const reason: unknown = signal.reason;
      // One original direct GET had no response. Closing the locally owned
      // transport is provable; whether the remote ever received it is not.
      if (
        !proveClose ||
        !isWebError(reason) ||
        reason.code !== 'WEB_TIMEOUT' ||
        !request ||
        response
      )
        return done(reason);
      closing = true;
      const pending = request;
      const finishClose = (observed: boolean) => {
        clearTimeout(grace);
        pending.removeListener('close', onClose);
        if (observed && pending.destroyed && (!pending.socket || pending.socket.destroyed))
          locallyClosedOriginalTimeouts.set(reason, proveClose);
        closing = false;
        done(reason);
      };
      const onClose = () => finishClose(true);
      const grace = setTimeout(() => finishClose(false), CLOSE_GRACE_MS);
      request.once('close', onClose);
      request.destroy();
    };
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) {
      abort();
      return;
    }
    try {
      transport = platformConfig
        ? platformPinnedTransport(url, address, signal, platformConfig)
        : null;
      state.requests++;
      request = https.request(
        transport?.url ?? url,
        {
          method: 'GET',
          agent: false,
          maxHeaderSize: 8192,
          rejectUnauthorized: true,
          servername: url.hostname,
          lookup: (_host, options, callback) =>
            options?.all
              ? callback(null, [address])
              : callback(null, address.address, address.family),
          headers: {
            'User-Agent': WEB_USER_AGENT,
            Accept: 'text/html, text/plain;q=0.9',
            'Accept-Encoding': 'identity',
            ...extraHeaders,
            ...transport?.options.headers
          },
          ...(transport
            ? {
                agent: transport.options.agent,
                servername: transport.options.servername,
                rejectUnauthorized: true
              }
            : {})
        },
        (res) => {
          if (closing || settled) {
            res.destroy();
            return;
          }
          response = res;
          const status = res.statusCode,
            headers = res.headers;
          if (typeof status !== 'number' || !Number.isSafeInteger(status)) {
            done(webFailure('WEB_HTTP_INVALID'));
            return;
          }
          const result = {
            url: url.href,
            status,
            contentType: headers['content-type'] ?? null,
            location: headers.location ?? null,
            body: Buffer.alloc(0)
          };
          state.responses++;
          if (status !== 200) {
            res.destroy();
            done(null, result);
            return;
          }
          const encoding = headers['content-encoding'];
          if (encoding && encoding.toLowerCase() !== 'identity') {
            done(webFailure('WEB_CONTENT_ENCODING'));
            return;
          }
          const length = headers['content-length'];
          if (
            length !== undefined &&
            (!/^[0-9]+$/.test(length) ||
              Number(length) > maximum ||
              Number(length) > state.remainingBytes)
          ) {
            done(webFailure('WEB_BODY_LIMIT'));
            return;
          }
          res.on('data', (chunk: Uint8Array) => {
            if (settled) return;
            const b = Buffer.from(chunk);
            bytes += b.length;
            state.receivedBytes += b.length;
            state.remainingBytes -= b.length;
            if (bytes > maximum || state.remainingBytes < 0) {
              done(webFailure('WEB_BODY_LIMIT'));
              return;
            }
            chunks.push(b);
          });
          res.once('end', () => {
            ended = true;
            done(null, { ...result, body: Buffer.concat(chunks) });
          });
          res.once('error', () => done(webFailure('WEB_HTTP_INTERRUPTED')));
          res.once('aborted', () => done(webFailure('WEB_HTTP_INTERRUPTED')));
          res.once('close', () => {
            if (!ended && !settled) done(webFailure('WEB_HTTP_INTERRUPTED'));
          });
        }
      );
      request.once('error', (error: NodeJS.ErrnoException & { statusCode?: number }) => {
        const status = error?.statusCode;
        if (error?.code === 'ERR_PROXY_TUNNEL') {
          done(
            webFailure(
              status === 429
                ? 'WEB_RATE_LIMITED'
                : typeof status === 'number' && [401, 403, 407].includes(status)
                  ? 'WEB_ACCESS_DENIED'
                  : 'WEB_PLATFORM_PROXY_FAILED',
              { ...(Number.isInteger(status) ? { httpStatus: status } : {}), failureLayer: 'proxy' }
            )
          );
          return;
        }
        done(webFailure('WEB_NETWORK_UNAVAILABLE'));
      });
      // Count before construction because the client may begin connecting early.
      request.end();
    } catch (error) {
      done(isWebError(error) ? error : webFailure('WEB_NETWORK_UNAVAILABLE'));
    }
  });
}
function httpFailure(status: number, classifyTemporaryHttp: boolean) {
  if (status === 401 || status === 403)
    return webFailure('WEB_ACCESS_DENIED', { httpStatus: status });
  if (status === 429) return webFailure('WEB_RATE_LIMITED', { httpStatus: status });
  if (classifyTemporaryHttp === true && (status === 408 || (status >= 500 && status < 600)))
    return webFailure('WEB_HTTP_TEMPORARY', { httpStatus: status });
  return webFailure('WEB_HTTP_STATUS', { httpStatus: status });
}
/** Explicitly admitted pages only. This API accepts no transport/proxy injection. */
export async function acquireWebPage(options: WebPageOptions) {
  return acquirePublicDocument(options);
}
// This host-only entry point is never a model tool; caller owns exact link authorization.
// One exact admitted URL, no redirects beyond the existing robot rules.
export async function acquireApprovedWebPdf(options: WebPdfOptions) {
  const {
    url,
    signal,
    networkProfile,
    preparedNetworkProfile,
    recordLocalTimeoutClose = false,
    classifyTemporaryHttp = false
  } = options ?? {};
  return acquirePublicDocument(
    {
      url,
      allowedUrls: [url],
      signal,
      networkProfile,
      preparedNetworkProfile,
      recordLocalTimeoutClose,
      classifyTemporaryHttp
    },
    true
  );
}
async function acquirePublicDocument(
  options: WebPageOptions,
  pdf?: false
): Promise<PageObservation>;
async function acquirePublicDocument(
  options: WebPageOptions,
  pdf: true
): Promise<DocumentObservation>;
async function acquirePublicDocument(
  options: WebPageOptions,
  pdf = false
): Promise<DocumentObservation> {
  const {
    url,
    allowedUrls,
    signal,
    limits: input,
    networkProfile = 'system-direct@1',
    preparedNetworkProfile,
    recordLocalTimeoutClose = false,
    classifyTemporaryHttp = false
  } = options ?? {};
  if (!['system-direct@1', PLATFORM_PROFILE].includes(networkProfile))
    throw webFailure('WEB_NETWORK_PROFILE_INVALID');
  const platformConfig = readPreparedWebNetworkProfile(
    preparedNetworkProfile ?? prepareWebNetworkProfile(networkProfile),
    networkProfile
  );
  // Only the exact host-approved linked-PDF entry point gets the larger
  // bounded transport. Keep at most the old allowance for all overhead.
  const limits = pdf
      ? {
          ...WEB_LIMITS,
          bodyBytes: LINKED_PDF_LIMITS.bytes,
          totalBytes: LINKED_PDF_LIMITS.bytes + 524288
        }
      : webLimits(input),
    requestedUrl = normalizeWebUrl(url);
  if (!Array.isArray(allowedUrls) || allowedUrls.length < 1 || allowedUrls.length > 16)
    throw webFailure('WEB_AUTHORITY_INVALID');
  const allowed = new Set(allowedUrls.map(normalizeWebUrl));
  if (allowed.size !== allowedUrls.length || !allowed.has(requestedUrl))
    throw webFailure('WEB_URL_NOT_ADMITTED');
  const deadlineAt = Date.now() + limits.timeoutMs;
  const controller = new AbortController(),
    timeout = setTimeout(() => controller.abort(webFailure('WEB_TIMEOUT')), limits.timeoutMs),
    forward = () => controller.abort(forwardWebAcquisitionAbort(signal?.reason));
  signal?.addEventListener('abort', forward, { once: true });
  if (signal?.aborted) forward();
  const state = {
      requests: 0,
      responses: 0,
      receivedBytes: 0,
      proxyConnectionAttempts: 0,
      remainingBytes: limits.totalBytes
    },
    redirects: WebTransportRecord['redirects'] = [],
    robots: WebTransportRecord['robots'] = [],
    cache = new Map<string, RobotsRules | null>(),
    dnsObservations: DnsObservation[] = [];
  function checkDeadline() {
    if (Date.now() >= deadlineAt && !controller.signal.aborted)
      controller.abort(webFailure('WEB_TIMEOUT'));
    aborted(controller.signal);
  }
  async function fetchPinned(
    u: URL,
    address: PublicAddress,
    maximum: number,
    headers: Headers = {},
    proveClose: Proof = false
  ) {
    checkDeadline();
    if (state.requests >= limits.requests) throw webFailure('WEB_REQUEST_LIMIT');
    return requestBytes(
      u,
      address,
      controller.signal,
      maximum,
      state,
      platformConfig,
      headers,
      proveClose
    );
  }
  const platformResolve = platformConfig
    ? createPlatformResolver(fetchPinned, dnsObservations)
    : null;
  async function fetchOne(
    href: string,
    maximum: number,
    headers: Headers | undefined,
    proveClose: Proof = false
  ) {
    checkDeadline();
    const u = new URL(normalizeWebUrl(href)),
      address = platformResolve
        ? await platformResolve(u.hostname)
        : await resolveAddress(
            u.hostname,
            controller.signal,
            Math.min(limits.dnsMs, limits.timeoutMs)
          );
    aborted(controller.signal);
    return fetchPinned(u, address, maximum, headers, proveClose);
  }
  async function rulesFor(page: string) {
    const origin = new URL(page).origin;
    if (cache.has(origin)) return cache.get(origin);
    let href = origin + '/robots.txt',
      redirectCount = 0;
    const hops: WebTransportRecord['robots'][number]['hops'] = [];
    while (true) {
      const proof =
        recordLocalTimeoutClose === true &&
        !platformConfig &&
        page === requestedUrl &&
        redirectCount === 0 &&
        state.requests === 0
          ? 'direct-original-robots-close@1'
          : false;
      const response = await fetchOne(href, limits.robotsBytes, undefined, proof);
      hops.push({ url: href, status: response.status });
      if (redirectCodes.has(response.status)) {
        if (++redirectCount > limits.redirects || typeof response.location !== 'string')
          throw webFailure('WEB_ROBOTS_REDIRECT');
        const next = normalizeWebUrl(new URL(response.location, href).href),
          u = new URL(next);
        if (u.origin !== origin || u.pathname !== '/robots.txt' || u.search)
          throw webFailure('WEB_ROBOTS_REDIRECT');
        href = next;
        continue;
      }
      if (response.status === 404 || response.status === 410) {
        const fact = { url: href, status: response.status, sha256: null, bytes: 0, hops };
        robots.push(fact);
        cache.set(origin, null);
        return null;
      }
      if (response.status !== 200) throw httpFailure(response.status, classifyTemporaryHttp);
      let text;
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(response.body);
      } catch {
        throw webFailure('WEB_ROBOTS_INVALID');
      }
      const normalized = boundedRobotsText(text);
      if (!isParser(robotsParser)) throw webFailure('WEB_ROBOTS_INVALID');
      const parser = robotsParser(href, normalized);
      const fact = {
        url: href,
        status: 200,
        sha256: digest(response.body),
        bytes: response.body.length,
        hops
      };
      robots.push(fact);
      cache.set(origin, parser);
      return parser;
    }
  }
  try {
    let href = requestedUrl;
    for (let i = 0; ; i++) {
      const rules = await rulesFor(href);
      aborted(controller.signal);
      if (rules && rules.isAllowed(normalizeRobotsOctets(href), WEB_USER_AGENT) !== true)
        throw webFailure('WEB_ROBOTS_DISALLOWED');
      const proveClose =
        recordLocalTimeoutClose === true &&
        !platformConfig &&
        i === 0 &&
        href === requestedUrl &&
        state.requests === 1 &&
        state.responses === 1
          ? 'direct-original-get-close@1'
          : false;
      const response = await fetchOne(
        href,
        limits.bodyBytes,
        pdf ? { Accept: 'application/pdf' } : undefined,
        proveClose
      );
      if (redirectCodes.has(response.status)) {
        if (i >= limits.redirects || typeof response.location !== 'string')
          throw webFailure('WEB_REDIRECT_LIMIT');
        const next = normalizeWebUrl(new URL(response.location, href).href);
        if (!allowed.has(next)) throw webFailure('WEB_REDIRECT_NOT_ADMITTED');
        redirects.push({ url: href, status: response.status, location: next });
        href = next;
        continue;
      }
      if (response.status !== 200) throw httpFailure(response.status, classifyTemporaryHttp);
      aborted(controller.signal);
      // Both formats require a valid Content-Type. The text reader rejects
      // a missing header as WEB_CONTENT_TYPE after checking the body size.
      const extraction = pdf
        ? {}
        : extractWebText(response.body, response.contentType ?? '', { limits });
      if (
        pdf &&
        (typeof response.contentType !== 'string' ||
          response.contentType.trim().toLowerCase() !== 'application/pdf')
      )
        throw webFailure('WEB_PDF_CONTENT_TYPE');
      if (pdf && !response.body.subarray(0, 5).equals(Buffer.from('%PDF-')))
        throw webFailure('WEB_PDF_INVALID_MAGIC');
      checkDeadline();
      return {
        body: response.body,
        requestedUrl,
        finalUrl: href,
        fetchedAt: new Date().toISOString(),
        contentType: response.contentType!,
        redirects,
        robots,
        ...extraction,
        networkProfile,
        dnsObservations,
        proxyConnectionAttempts: state.proxyConnectionAttempts,
        receivedBytes: state.receivedBytes,
        requestCount: state.requests
      };
    }
  } catch (error) {
    const safe: WebError = isWebError(error) ? error : webFailure('WEB_ACQUISITION_FAILED');
    safe.requestCount = state.requests;
    safe.responseCount = state.responses;
    safe.receivedBytes = state.receivedBytes;
    safe.proxyConnectionAttempts = state.proxyConnectionAttempts;
    safe.dispatchState =
      state.requests === 0
        ? 'not-dispatched'
        : state.responses < state.requests
          ? 'outcome-unknown'
          : 'response-observed';
    safe.automaticReplayAllowed = false;
    throw safe;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', forward);
  }
}

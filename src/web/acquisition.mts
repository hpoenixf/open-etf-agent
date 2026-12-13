import { mkdir, open, constants } from 'node:fs/promises';
import { join } from 'node:path';
import { inspectResearchProject, readProjectJson } from '../research-project.mjs';
import { loadProjectSources, persistWebAcquisition } from '../project-sources.mjs';
import { safeDirectory, ensureSafeDirectory, publishImmutable } from '../storage-files.mjs';
import {
  acquireWebPage,
  prepareWebNetworkProfile,
  originalDirectGetTimeoutProof
} from '../web-transport.mjs';
import { normalizeWebUrl, webAcquisitionDeadline, WEB_LIMITS } from '../web-policy.mjs';
import {
  normalizeWebAcquisitionPlan,
  validateWebAcquisitionTerminal,
  acquisitionBytes,
  acquisitionHash,
  ACQUISITION_LIMITS,
  ACQUISITION_PLATFORM_LIMITS
} from '../web-acquisition-records.mjs';

import type { WebTerminal, WebPlan, LocalTimeoutClose } from './acquisition-records.mts';
import type { extractWebText } from './extraction.mts';
type WebIdentity = { projectDir: string; acquisitionId: string };
export type AcquireWebSources = WebIdentity & {
  urls: readonly string[];
  allowedRedirectUrls?: readonly string[];
  baseManifestSha256?: string | null;
  approvePublicFetch: true;
  networkProfile?: 'system-direct@1' | 'platform-doh-pinned@1';
  recordLocalTimeoutClose?: boolean;
  classifyTemporaryHttp?: boolean;
  signal?: AbortSignal;
};
export type WebAcquisitionStatus =
  | { status: 'unknown'; acquisitionId: string; automaticReplayAllowed: false; reason: string }
  | { status: 'unknown'; plan: WebPlan; automaticReplayAllowed: false }
  | ({ plan: WebPlan } & WebTerminal);
type PageObservation = ReturnType<typeof extractWebText> & {
  body: Buffer;
  requestedUrl: string;
  finalUrl: string;
  fetchedAt: string;
  redirects: readonly unknown[];
  robots: readonly unknown[];
  requestCount: number;
  receivedBytes: number;
};
type DispatchFacts = {
  requestCount?: unknown;
  responseCount?: unknown;
  receivedBytes?: unknown;
  code?: unknown;
  dispatchState?: unknown;
};
const integer = (n: unknown): n is number => Number.isSafeInteger(n);
function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
function id(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value))
    fail('WEB_ACQUISITION_ID_INVALID');
}
async function syncDirectory(path: string) {
  const handle = await open(path, constants.O_RDONLY);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}
async function publish(path: string, name: string, value: unknown) {
  await publishImmutable(path, name, acquisitionBytes(value));
  await syncDirectory(path);
}

/** A finite explicit acquisition. An existing operation ID is never dispatched again. */
export async function acquireProjectWebSources(options: AcquireWebSources) {
  const {
    projectDir: rootDir,
    acquisitionId,
    urls,
    allowedRedirectUrls = [],
    baseManifestSha256 = null,
    approvePublicFetch = false,
    networkProfile = 'system-direct@1',
    recordLocalTimeoutClose = false,
    classifyTemporaryHttp = false,
    signal
  } = options ?? {};
  if (approvePublicFetch !== true) fail('WEB_ACQUISITION_APPROVAL_REQUIRED');
  signal?.throwIfAborted();
  id(acquisitionId);
  if (
    !Array.isArray(urls) ||
    urls.length < 1 ||
    urls.length > 4 ||
    !Array.isArray(allowedRedirectUrls) ||
    allowedRedirectUrls.length > 12
  )
    fail('WEB_ACQUISITION_SELECTION_INVALID');
  const selected = urls.map(normalizeWebUrl),
    redirects = allowedRedirectUrls.map(normalizeWebUrl);
  if (
    new Set(selected).size !== selected.length ||
    new Set(redirects).size !== redirects.length ||
    redirects.some((u) => selected.includes(u))
  )
    fail('WEB_ACQUISITION_SELECTION_INVALID');
  const projectDir = await safeDirectory(rootDir);
  const project = await inspectResearchProject({ projectDir });
  const preparedNetworkProfile = prepareWebNetworkProfile(networkProfile),
    platform = networkProfile === 'platform-doh-pinned@1';
  const plan = normalizeWebAcquisitionPlan({
    schemaVersion: platform ? 'web-acquisition-plan@2' : 'web-acquisition-plan@1',
    projectId: project.projectId,
    acquisitionId,
    baseManifestSha256,
    urls: selected,
    allowedUrls: [...selected, ...redirects],
    profile: 'public-static-web@1',
    limits: { ...(platform ? ACQUISITION_PLATFORM_LIMITS : ACQUISITION_LIMITS) },
    ...(platform ? { networkProfile } : {})
  });
  if (baseManifestSha256 !== null)
    await loadProjectSources({ projectDir, manifestSha256: baseManifestSha256, signal });
  const operations = await ensureSafeDirectory(join(projectDir, 'web-acquisitions')),
    directory = join(operations, acquisitionId);
  // mkdir claims the operation before any request. Even a crash before plan
  // publication leaves a held identity; neither failure nor time permits replay.
  try {
    await mkdir(directory, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') fail('WEB_ACQUISITION_ALREADY_EXISTS');
    throw error;
  }
  await syncDirectory(operations);
  await safeDirectory(directory);
  await publish(directory, 'plan.json', plan);
  const controller = new AbortController(),
    forward = () =>
      controller.abort(Object.assign(new Error('WEB_CANCELLED'), { code: 'WEB_CANCELLED' })),
    timer = setTimeout(
      () => controller.abort(webAcquisitionDeadline()),
      ACQUISITION_LIMITS.timeoutMs
    );
  signal?.addEventListener('abort', forward, { once: true });
  if (signal?.aborted) forward();
  const observations: PageObservation[] = [];
  let requests = 0,
    bytes = 0,
    textBytes = 0,
    receivedBytes = 0,
    active = false;
  try {
    for (const url of selected) {
      controller.signal.throwIfAborted();
      if (requests >= plan.limits.requests) fail('WEB_REQUEST_LIMIT');
      if (
        bytes >= plan.limits.originalBytes ||
        (plan.schemaVersion === 'web-acquisition-plan@2' &&
          receivedBytes >= plan.limits.networkBytes)
      )
        fail('WEB_ACQUISITION_TOTAL_LIMIT');
      active = true;
      // This entry only returns a text page. The shared JS transport also serves PDFs.
      const observation: PageObservation = (await acquireWebPage({
        url,
        allowedUrls: plan.allowedUrls,
        signal: controller.signal,
        networkProfile,
        preparedNetworkProfile,
        classifyTemporaryHttp,
        recordLocalTimeoutClose:
          recordLocalTimeoutClose === true &&
          !platform &&
          plan.urls.length === 1 &&
          plan.allowedUrls.length === 1,
        limits: {
          requests: plan.limits.requests - requests,
          bodyBytes: Math.min(WEB_LIMITS.bodyBytes, plan.limits.originalBytes - bytes),
          totalBytes:
            plan.schemaVersion === 'web-acquisition-plan@2'
              ? Math.min(WEB_LIMITS.totalBytes, plan.limits.networkBytes - receivedBytes)
              : Math.min(WEB_LIMITS.totalBytes, plan.limits.originalBytes - bytes + 524288)
        }
      })) as Awaited<ReturnType<typeof acquireWebPage>> & ReturnType<typeof extractWebText>;
      active = false;
      requests += observation.requestCount;
      receivedBytes += observation.receivedBytes;
      bytes += observation.body.length;
      textBytes += Buffer.byteLength(observation.pages.join(''));
      if (bytes > ACQUISITION_LIMITS.originalBytes || textBytes > ACQUISITION_LIMITS.textBytes)
        fail('WEB_ACQUISITION_TOTAL_LIMIT');
      observations.push(observation);
    }
    const result = await persistWebAcquisition({
      projectDir,
      admission: plan,
      observations,
      signal: controller.signal
    });
    const terminal = {
      schemaVersion: platform ? 'web-acquisition-terminal@2' : 'web-acquisition-terminal@1',
      projectId: project.projectId,
      acquisitionId,
      admissionSha256: acquisitionHash(plan),
      status: 'succeeded',
      manifestSha256: result.manifestSha256,
      completedPages: observations.length,
      requestCount: requests,
      unknownRequests: 0,
      originalBytes: bytes,
      textBytes,
      automaticReplayAllowed: false,
      ...(platform ? { networkProfile, receivedBytes } : {})
    } as const;
    validateWebAcquisitionTerminal(terminal, plan);
    await publish(directory, 'terminal.json', terminal);
    return { ...result, acquisition: terminal };
  } catch (cause) {
    const error = cause as DispatchFacts | null | undefined;
    // A dispatch may outlive the caller's wait. Account only observed owner facts,
    // and preserve an unknown rather than guessing successful remote settlement.
    const partial = active && integer(error?.requestCount) ? error.requestCount : 0;
    const dispatchOutcomeKnown =
      !active ||
      error?.dispatchState === 'not-dispatched' ||
      error?.dispatchState === 'outcome-unknown' ||
      error?.dispatchState === 'response-observed';
    const unknown = !dispatchOutcomeKnown
      ? null
      : active
        ? error?.dispatchState === 'not-dispatched'
          ? 0
          : Math.max(0, partial - (integer(error?.responseCount) ? error.responseCount : 0))
        : 0;
    const code =
      typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{1,80}$/.test(error.code)
        ? error.code
        : 'WEB_ACQUISITION_FAILED';
    const closeProof: LocalTimeoutClose | undefined = originalDirectGetTimeoutProof(cause);
    const localTimeoutClose =
      recordLocalTimeoutClose === true &&
      !platform &&
      active &&
      !signal?.aborted &&
      code === 'WEB_TIMEOUT' &&
      unknown === 1 &&
      ((closeProof === 'direct-original-get-close@1' && partial === 2) ||
        (closeProof === 'direct-original-robots-close@1' && partial === 1)) &&
      plan.urls.length === 1 &&
      plan.allowedUrls.length === 1 &&
      observations.length === 0;
    const terminal = {
      schemaVersion: platform ? 'web-acquisition-terminal@2' : 'web-acquisition-terminal@1',
      projectId: project.projectId,
      acquisitionId,
      admissionSha256: acquisitionHash(plan),
      status: 'failed',
      manifestSha256: null,
      completedPages: observations.length,
      requestCount: requests + partial,
      unknownRequests: unknown,
      dispatchOutcomeKnown,
      code,
      automaticReplayAllowed: false,
      ...(localTimeoutClose ? { localTimeoutClose: closeProof } : {}),
      ...(platform
        ? {
            networkProfile,
            receivedBytes:
              receivedBytes + (active && integer(error?.receivedBytes) ? error.receivedBytes : 0)
          }
        : {})
    };
    try {
      validateWebAcquisitionTerminal(terminal, plan);
      await publish(directory, 'terminal.json', terminal);
    } catch {
      /* original held plan remains authoritative on persistence uncertainty */
    }
    throw Object.assign(new Error(code), { code, acquisition: terminal });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', forward);
  }
}

export async function inspectWebAcquisition(options: WebIdentity): Promise<WebAcquisitionStatus> {
  const { projectDir: rootDir, acquisitionId } = options ?? {};
  id(acquisitionId);
  const projectDir = await safeDirectory(rootDir);
  const project = await inspectResearchProject({ projectDir });
  const directory = await safeDirectory(join(projectDir, 'web-acquisitions', acquisitionId));
  let plan;
  try {
    plan = normalizeWebAcquisitionPlan(await readProjectJson(join(directory, 'plan.json'), 65536));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return {
        status: 'unknown',
        acquisitionId,
        automaticReplayAllowed: false,
        reason: 'operation claimed before readable plan'
      };
    throw error;
  }
  if (plan.projectId !== project.projectId || plan.acquisitionId !== acquisitionId)
    fail('WEB_ACQUISITION_IDENTITY_CHANGED');
  let wire: unknown;
  try {
    wire = await readProjectJson(join(directory, 'terminal.json'), 8192);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return { plan, status: 'unknown', automaticReplayAllowed: false };
    throw error;
  }
  const terminal = validateWebAcquisitionTerminal(wire, plan);
  if (terminal.status === 'succeeded') {
    const source = await loadProjectSources({
      projectDir,
      manifestSha256: terminal.manifestSha256
    });
    if (
      source.manifest.schemaVersion !== 'project-sources@2' ||
      !source.webAcquisition ||
      source.manifest.acquisition.admissionSha256 !== terminal.admissionSha256 ||
      Object.entries(source.webAcquisition).some(
        ([k, v]) => terminal[k as keyof typeof terminal] !== v
      )
    )
      fail('WEB_ACQUISITION_IDENTITY_CHANGED');
  }
  return { plan, ...terminal };
}

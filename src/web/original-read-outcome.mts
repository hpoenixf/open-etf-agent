import { isDeepStrictEqual } from 'node:util';
import { normalizeRobotsOctets, ownerDocumentUrl } from './policy.mts';

export const ORIGINAL_READ_OUTCOME = 'original-read-outcome@1';
const readTools = new Set(['public_web_read', 'public_web_continue', 'public_web_linked_pdf_page']);
const transientCodes = new Set([
  'WEB_DNS_TIMEOUT',
  'WEB_DNS_UNAVAILABLE',
  'WEB_TIMEOUT',
  'WEB_NETWORK_UNAVAILABLE',
  'WEB_HTTP_INTERRUPTED',
  'WEB_HTTP_TEMPORARY',
  'WEB_RATE_LIMITED',
  'PDF_TIMEOUT'
]);
const safeRetryCodes = new Set([
  'WEB_DNS_TIMEOUT',
  'WEB_DNS_UNAVAILABLE',
  'WEB_TIMEOUT',
  'WEB_HTTP_INTERRUPTED'
]);

type Fields = Record<string, unknown>;
type ReadCall = Fields & { id: string; name: string; arguments: Fields };
type Status = 'rule-blocked' | 'temporary-failure' | 'verified' | 'partial';
type Blocked = Extract<Status, 'rule-blocked' | 'temporary-failure'>;
type Coverage = Fields & { complete: boolean };
export type OriginalReadOutcome = {
  schemaVersion: typeof ORIGINAL_READ_OUTCOME;
  status: Status;
  citation: 'original-read' | 'link-only';
  coverage?: Coverage;
  acquisitionAttempt?: true;
  sourceBlocked?: true;
  retryAllowed?: boolean;
  message?: string;
};
type ReadResult = { call: ReadCall; value: Fields & { readOutcome: OriginalReadOutcome } };
type Decision = { blocked: Blocked; attempt?: never } | { attempt: 1 | 2; blocked?: never };
type ReadOptions = {
  url?: unknown;
  attempt?: number;
  coverage?: Coverage;
  sourceBlocked?: boolean;
  blocked?: Blocked;
};
const object = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
export function retryableOriginalRead(code: unknown) {
  return typeof code === 'string' && safeRetryCodes.has(code);
}

// Match the same requested URL, including equivalent spellings of unreserved
// URL octets. Preserve query values and do not rewrite the dispatched URL.
function sourceKey(url: unknown) {
  try {
    return normalizeRobotsOctets(ownerDocumentUrl(url));
  } catch {
    return null;
  }
}

export function* pairedOriginalReads(
  messages: readonly unknown[],
  beforeCallId?: string
): Generator<ReadResult> {
  for (let i = 0; i < messages.length; i++) {
    const frame = messages[i];
    if (!object(frame) || frame.role !== 'assistant' || !Array.isArray(frame.calls)) continue;
    for (const [offset, call] of (frame.calls as unknown[]).entries()) {
      if (!object(call)) continue;
      if (beforeCallId !== undefined && call?.id === beforeCallId) return;
      if (typeof call.name !== 'string' || !readTools.has(call.name)) continue;
      const reply = messages[i + offset + 1];
      if (!object(reply) || !object(reply.result)) continue;
      const result = reply.result;
      if (
        reply.role !== 'tool' ||
        reply.callId !== call.id ||
        result?.callId !== call.id ||
        result.status !== 'succeeded' ||
        result.dispatched !== true ||
        [result.original, result.effective].some(
          (value) => value && !isDeepStrictEqual(value, call)
        )
      )
        continue;
      if (
        object(result.value) &&
        object(result.value.readOutcome) &&
        result.value.readOutcome.schemaVersion === ORIGINAL_READ_OUTCOME
      )
        // Call arguments and outcomes are already admitted by the host. Here only
        // the exact ordered tool-call / tool-reply relationship is established.
        yield { call: call as ReadCall, value: result.value as ReadResult['value'] };
    }
  }
}

export function previousOriginalRead(
  messages: readonly unknown[],
  callId: string,
  url: unknown,
  { tool, linkId }: { tool?: string; linkId?: string } = {}
): Decision {
  const key = sourceKey(url);
  let temporaryFailures = 0,
    previous: OriginalReadOutcome | undefined,
    firstTemporaryFailure: ReadCall | undefined;
  for (const { call, value } of pairedOriginalReads(messages, callId)) {
    if (!key || sourceKey(call.name === 'public_web_read' ? call.arguments.url : value.url) !== key)
      continue;
    const read = value.readOutcome;
    if (read.status === 'rule-blocked' && read.sourceBlocked) return { blocked: 'rule-blocked' };
    if (read.acquisitionAttempt === true) {
      previous = read;
      if (read.status === 'temporary-failure') {
        temporaryFailures++;
        firstTemporaryFailure ??= call;
      }
    }
  }
  if (
    previous?.status === 'temporary-failure' &&
    (!previous.retryAllowed || temporaryFailures >= 2)
  )
    return { blocked: 'temporary-failure' };
  if (
    tool === 'public_web_linked_pdf_page' &&
    firstTemporaryFailure &&
    (firstTemporaryFailure.name !== tool || firstTemporaryFailure.arguments.linkId !== linkId)
  )
    return { blocked: 'temporary-failure' };
  return { attempt: firstTemporaryFailure ? 2 : 1 };
}

export function originalReadValue<T extends Fields>(
  value: T,
  { url = value.url, attempt = 0, coverage, sourceBlocked = false, blocked }: ReadOptions = {}
) {
  const { code, reason, hint, ...readerValue } = value;
  const error = code ?? reason;
  const original = typeof value.text === 'string' && Boolean(value.text.trim());
  const transient = typeof error === 'string' && transientCodes.has(error);
  const status =
    blocked ??
    (coverage
      ? coverage.complete && original
        ? 'verified'
        : 'partial'
      : transient
        ? 'temporary-failure'
        : 'rule-blocked');
  const outcome: OriginalReadOutcome = {
    schemaVersion: ORIGINAL_READ_OUTCOME,
    status,
    citation: original ? 'original-read' : 'link-only',
    ...(coverage ? { coverage } : {}),
    ...(attempt ? { acquisitionAttempt: true } : {}),
    ...(sourceBlocked && status === 'rule-blocked' ? { sourceBlocked: true } : {}),
    ...(status === 'temporary-failure'
      ? {
          retryAllowed:
            !blocked &&
            attempt === 1 &&
            retryableOriginalRead(error) &&
            value.requestOutcome !== 'unknown'
        }
      : {})
  };
  if (!original) {
    outcome.message =
      status === 'partial'
        ? 'Only the stated portion or navigation metadata was available. Cite the original only after reading its text.'
        : status === 'temporary-failure'
          ? outcome.retryAllowed
            ? 'The original is temporarily unavailable. One new read attempt is allowed if it is still needed.'
            : 'The original is temporarily unavailable. Continue with materials already read.'
          : 'The original could not be read within the access or extraction rules. Use verified material or label this URL as a link only.';
  }
  return { ...readerValue, ...(url === undefined ? {} : { url }), readOutcome: outcome };
}

export function heldOriginalRead(kind: string, url: string, status: Blocked) {
  return originalReadValue(
    { kind, status: 'unavailable' },
    { url, blocked: status, sourceBlocked: status === 'rule-blocked' }
  );
}

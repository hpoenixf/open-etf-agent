import { createPublicKey, verify } from 'node:crypto';
import { readCatalogPage, sha256 } from '../artifacts/source.mts';
import { webOriginalBytes } from '../artifacts/web-source.mts';
import { inspectWebAcquisition } from '../web/acquisition.mts';
import { normalizeWebUrl } from '../web/policy.mts';
import { loadProjectSources } from './sources.mts';

const CLAIM = 'open-etf-source-claim@1';
const CORRECTION = 'open-etf-source-correction@1';
const scopes = [
  'subject',
  'field',
  'period',
  'basis',
  'market',
  'asOf',
  'currency',
  'unit'
] as const;
const MAX_RECORD_BYTES = 8192;
type Scope = Record<(typeof scopes)[number], string>;
type Claim = Scope & { value: string };
type Pick = { acquisitionId: string; url: string; line: number };
type Fields = Record<string, unknown>;

function isObject(value: unknown): value is Fields {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function keys(value: unknown, required: string[], optional: string[] = []): value is Fields {
  return (
    isObject(value) &&
    required.every((k) => Object.hasOwn(value, k)) &&
    Object.keys(value).every((k) => required.includes(k) || optional.includes(k))
  );
}
function requiredSelection(value: unknown): Pick {
  if (
    !keys(value, ['acquisitionId', 'url', 'line']) ||
    typeof value.acquisitionId !== 'string' ||
    !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(value.acquisitionId) ||
    value.acquisitionId.trim() !== value.acquisitionId ||
    typeof value.line !== 'number' ||
    !Number.isSafeInteger(value.line) ||
    value.line < 1 ||
    value.line > 262144 ||
    typeof value.url !== 'string' ||
    normalizeWebUrl(value.url) !== value.url
  )
    throw Object.assign(new Error('SOURCE_COMPARE_SELECTION_INVALID'), {
      code: 'SOURCE_COMPARE_SELECTION_INVALID'
    });
  return { acquisitionId: value.acquisitionId, url: value.url, line: value.line };
}
function jsonRecord(text: string) {
  if (Buffer.byteLength(text) > MAX_RECORD_BYTES) return null;
  try {
    const wire: unknown = JSON.parse(text);
    // A compact, reversible encoding rejects duplicate keys and ambiguous wire text.
    return isObject(wire) && JSON.stringify(wire) === text ? wire : null;
  } catch {
    return null;
  }
}
function slug(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(value) &&
    value.trim() === value
  );
}
function day(value: string) {
  const d = new Date(value + 'T00:00:00.000Z');
  return !Number.isNaN(+d) && d.toISOString().slice(0, 10) === value;
}
function period(value: string) {
  if (value.trim() !== value) return false;
  if (/^\d{4}(?:-Q[1-4])?$/.test(value)) return true;
  if (!/^\d{4}-\d{2}-\d{2}\/\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [first, last] = value.split('/');
  return first <= last && day(first) && day(last);
}
function instant(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const d = new Date(value);
  return !Number.isNaN(+d) && d.toISOString() === value;
}
function parseScope(wire: Fields): Scope | null {
  const { subject, field, period: p, basis, market, asOf, currency, unit } = wire;
  if (
    !slug(subject) ||
    !slug(field) ||
    typeof p !== 'string' ||
    !period(p) ||
    !slug(basis) ||
    !slug(market) ||
    typeof asOf !== 'string' ||
    !instant(asOf) ||
    typeof currency !== 'string' ||
    !/^(?:[A-Z]{3}|none)$/.test(currency) ||
    currency.trim() !== currency ||
    !slug(unit)
  )
    return null;
  return { subject, field, period: p, basis, market, asOf, currency, unit };
}

function exactDecimal(value: string) {
  const [integer, fraction = ''] = value.split('.');
  const digits = fraction.replace(/0+$/, '');
  return digits ? `${integer}.${digits}` : integer === '-0' ? '0' : integer;
}
function parseClaim(line: string): Claim | null {
  const wire = jsonRecord(line);
  if (
    !keys(wire, ['schemaVersion', 'value', ...scopes]) ||
    wire.schemaVersion !== CLAIM ||
    typeof wire.value !== 'string' ||
    wire.value.trim() !== wire.value ||
    !/^-?(?:0|[1-9]\d{0,63})(?:\.\d{1,64})?$/.test(wire.value)
  )
    return null;
  const scope = parseScope(wire);
  return scope ? { ...scope, value: wire.value } : null;
}

async function completed(projectDir: string, acquisitionId: string) {
  try {
    const acquisition = await inspectWebAcquisition({ projectDir, acquisitionId });
    if (
      acquisition.status === 'unknown' ||
      (acquisition.status === 'failed' &&
        (acquisition.unknownRequests !== 0 || acquisition.dispatchOutcomeKnown !== true))
    )
      return { reason: 'acquisition-unknown' } as const;
    if (acquisition.status !== 'succeeded') return { reason: 'acquisition-failed' } as const;
    const saved = await loadProjectSources({
      projectDir,
      manifestSha256: acquisition.manifestSha256
    });
    return { acquisition, saved } as const;
  } catch (error) {
    return {
      reason:
        (error as NodeJS.ErrnoException).code === 'ENOENT'
          ? 'acquisition-missing'
          : 'acquisition-not-verified'
    } as const;
  }
}
type SourceOwner = {
  projectDir: string;
  acquisitions: Map<string, ReturnType<typeof completed>>;
};
async function retained(owner: SourceOwner, pick: Pick) {
  let pending = owner.acquisitions.get(pick.acquisitionId);
  if (!pending) {
    pending = completed(owner.projectDir, pick.acquisitionId);
    owner.acquisitions.set(pick.acquisitionId, pending);
  }
  const result = await pending;
  if ('reason' in result) return { reason: result.reason };
  const { acquisition, saved } = result;
  const catalog = saved.catalog;
  if (!catalog) return { reason: 'source-not-in-acquisition' };
  const document = catalog.documents.find(
    (d) =>
      d.web?.acquisitionId === pick.acquisitionId &&
      d.web.admissionSha256 === acquisition.admissionSha256 &&
      d.web.requestedUrl === pick.url
  );
  const web = document?.web;
  if (!document || !web) return { reason: 'source-not-in-acquisition' };
  const reference = {
    acquisitionId: pick.acquisitionId,
    manifestSha256: acquisition.manifestSha256,
    documentId: document.id,
    requestedUrl: web.requestedUrl,
    url: web.finalUrl,
    originalSha256: web.originalSha256,
    // The verified terminal counts every content and robots hop. One admitted
    // page with two responses proves a direct document and one direct robots read,
    // including cases where a redirect returns to the same requested URL.
    directAcquisition: acquisition.plan.urls.length === 1 && acquisition.requestCount === 2,
    line: pick.line
  };
  if (web.originalMediaType !== 'text/plain')
    return { reference, reason: 'unsupported-source-format' };
  let raw: string;
  try {
    raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      webOriginalBytes(web, document.originalBase64)
    );
  } catch {
    return { reference, reason: 'unverified-original-text' };
  }
  if (raw !== document.pages.join('')) return { reference, reason: 'unverified-original-text' };
  const lines = raw.split('\n'),
    line = lines[pick.line - 1];
  if (!line || Buffer.byteLength(line) > MAX_RECORD_BYTES)
    return { reference, reason: 'line-unavailable' };
  const offset = lines.slice(0, pick.line - 1).reduce((total, text) => total + text.length + 1, 0);
  let pageStart = 0;
  for (const [i, text] of document.pages.entries()) {
    const pageEnd = pageStart + text.length;
    if (offset >= pageStart && offset + line.length <= pageEnd) {
      const page = readCatalogPage(catalog, { documentId: document.id, page: i + 1 });
      return {
        reference: {
          ...reference,
          page: page.page,
          sourceId: page.sourceId,
          pageSha256: page.sha256,
          lineSha256: sha256(line)
        },
        line: line.endsWith('\r') ? line.slice(0, -1) : line,
        raw
      };
    }
    pageStart = pageEnd;
  }
  return { reference, reason: 'line-spans-pages' };
}
type Retained = Extract<Awaited<ReturnType<typeof retained>>, { raw: string }>;
async function side(owner: SourceOwner, pick: Pick) {
  const source = await retained(owner, pick);
  if (source.raw === undefined)
    return { selection: pick, reference: source.reference, reason: source.reason };
  const claim = parseClaim(source.line);
  return claim
    ? { reference: source.reference, claim }
    : { reference: source.reference, reason: 'unsupported-claim-format' };
}

function trustedAuthority(config: string | undefined) {
  if (!config || Buffer.byteLength(config) > 1024) return null;
  try {
    const wire: unknown = JSON.parse(config);
    if (
      !keys(wire, ['issuer', 'origin', 'publicKeySpki']) ||
      !slug(wire.issuer) ||
      typeof wire.origin !== 'string' ||
      normalizeWebUrl(wire.origin + '/') !== wire.origin + '/' ||
      new URL(wire.origin).origin !== wire.origin ||
      typeof wire.publicKeySpki !== 'string' ||
      !/^[a-zA-Z0-9_-]{59}$/.test(wire.publicKeySpki)
    )
      return null;
    const der = Buffer.from(wire.publicKeySpki, 'base64url');
    const key = createPublicKey({ key: der, format: 'der', type: 'spki' });
    if (
      key.asymmetricKeyType !== 'ed25519' ||
      wire.publicKeySpki !== der.toString('base64url') ||
      !der.equals(key.export({ format: 'der', type: 'spki' }))
    )
      return null;
    return { issuer: wire.issuer, origin: wire.origin, key, sha256: sha256(der) };
  } catch {
    return null;
  }
}
type SourceReference = Retained['reference'];
function binds(wire: unknown, ref: SourceReference) {
  return (
    keys(wire, ['url', 'sha256', 'line']) &&
    wire.url === ref.url &&
    wire.sha256 === ref.originalSha256 &&
    wire.line === ref.line
  );
}
async function proveCorrection(
  owner: SourceOwner,
  pick: Pick | undefined,
  config: string | undefined,
  a: { reference: SourceReference; claim: Claim },
  b: { reference: SourceReference; claim: Claim }
) {
  if (!pick) return { status: 'not-selected' } as const;
  const notice = await retained(owner, pick);
  if (notice.raw === undefined)
    return { status: 'unverified', reason: notice.reason, reference: notice.reference } as const;
  const reference = notice.reference;
  const unverified = (reason: string) => ({ status: 'unverified', reason, reference }) as const;
  const pin = trustedAuthority(config);
  if (!pin) return unverified('publisher-authority-not-configured');
  const references = [a.reference, b.reference, reference];
  if (!references.every((r) => new URL(r.url).origin === pin.origin))
    return unverified('publisher-origin-mismatch');
  if (!references.every((r) => r.requestedUrl === r.url && r.directAcquisition))
    return unverified('publisher-transport-not-direct');
  if (pick.line !== 1 || Buffer.byteLength(notice.raw) > MAX_RECORD_BYTES)
    return unverified('unsupported-notice-format');
  const [payload, signature, ending, ...more] = notice.raw.split('\n');
  if (ending !== '' || more.length || !/^[a-zA-Z0-9_-]{86}$/.test(signature ?? ''))
    return unverified('unsupported-notice-format');
  const wire = jsonRecord(payload);
  if (
    !keys(wire, ['schemaVersion', 'issuer', 'scope', 'previous', 'replacement']) ||
    wire.schemaVersion !== CORRECTION ||
    !keys(wire.scope, [...scopes])
  )
    return unverified('unsupported-notice-format');
  const scope = parseScope(wire.scope);
  if (!scope || scopes.some((key) => scope[key] !== a.claim[key] || scope[key] !== b.claim[key]))
    return unverified('notice-scope-mismatch');
  const sig = Buffer.from(signature, 'base64url');
  if (
    wire.issuer !== pin.issuer ||
    sig.toString('base64url') !== signature ||
    !verify(null, Buffer.from(CORRECTION + '\n' + payload), pin.key, sig)
  )
    return unverified('publisher-signature-unverified');
  const preferred =
    binds(wire.previous, a.reference) && binds(wire.replacement, b.reference)
      ? 'right'
      : binds(wire.previous, b.reference) && binds(wire.replacement, a.reference)
        ? 'left'
        : null;
  if (!preferred || a.reference.originalSha256 === b.reference.originalSha256)
    return unverified('notice-originals-mismatch');
  return {
    status: 'publisher-verified',
    preferred,
    issuer: pin.issuer,
    publicKeySha256: pin.sha256,
    reference
  } as const;
}

/** Read only: compare source bytes selected from the existing terminal acquisition owner. */
export async function compareProjectSources(
  projectDir: string,
  selection: unknown,
  operatorAuthority?: string
) {
  if (!keys(selection, ['left', 'right'], ['notice']))
    throw Object.assign(new Error('SOURCE_COMPARE_SELECTION_INVALID'), {
      code: 'SOURCE_COMPARE_SELECTION_INVALID'
    });
  const leftPick = requiredSelection(selection.left);
  const rightPick = requiredSelection(selection.right);
  const noticePick =
    selection.notice === undefined ? undefined : requiredSelection(selection.notice);
  const owner: SourceOwner = { projectDir, acquisitions: new Map() };
  const left = await side(owner, leftPick);
  const right = await side(owner, rightPick);
  const view = { schemaVersion: 'open-etf-source-comparison@1', left, right };

  if (!left.claim || !right.claim)
    return { ...view, status: 'unresolved', reason: 'claim-unavailable' };
  if (
    left.reference.sourceId === right.reference.sourceId &&
    left.reference.line === right.reference.line
  )
    return { ...view, status: 'unresolved', reason: 'same-source-line' };
  const differences = scopes.filter((k) => left.claim[k] !== right.claim[k]);
  if (differences.length) return { ...view, status: 'incomparable', differences };
  if (exactDecimal(left.claim.value) === exactDecimal(right.claim.value))
    return { ...view, status: 'equal' };
  const correction = await proveCorrection(
    owner,
    noticePick,
    operatorAuthority,
    { reference: left.reference, claim: left.claim },
    { reference: right.reference, claim: right.claim }
  );
  return correction.status === 'publisher-verified'
    ? { ...view, status: 'officially-corrected', correction }
    : { ...view, status: 'unresolved', reason: 'conflicting-values', correction };
}

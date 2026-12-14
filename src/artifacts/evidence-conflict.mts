import { exact, sourceDescriptor, validateSourceDescriptor } from './result-contract.mts';
import { sha256 } from './source.mts';
import type { ResultRef, SourceDescriptor } from './result-contract.mts';
import type { createResultStore, StoredSource } from './result-store.mts';

type EvidenceOwner = Pick<Awaited<ReturnType<typeof createResultStore>>, 'resolve' | 'read'>;
type Locator = { sourceId: string; resultRef: ResultRef<'result'>; line: number };

const dimensions = [
  'subject',
  'periodStart',
  'periodEnd',
  'metric',
  'measurementBasis',
  'unit',
  'currency',
  'asOf',
  'marketContext'
] as const;
type Dimension = (typeof dimensions)[number];
type Claim = Readonly<Record<Dimension, string> & { reportedValue: string }>;
const scopeKeys = ['schemaVersion', ...dimensions, 'reportedValue'] as const;
const labels = ['subject', 'metric', 'measurementBasis', 'unit', 'marketContext'] as const;
function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
const label = (v: unknown): v is string =>
  typeof v === 'string' &&
  v.length > 0 &&
  v === v.trim() &&
  Buffer.byteLength(v) <= 200 &&
  !/[\p{Cc}\p{Cf}\uD800-\uDFFF]/u.test(v);
function day(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const ts = Date.parse(v + 'T00:00:00.000Z');
  return Number.isFinite(ts) && new Date(ts).toISOString().slice(0, 10) === v;
}
function instant(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v))
    return false;
  const ts = Date.parse(v);
  return Number.isFinite(ts) && new Date(ts).toISOString() === v;
}

// Normalize only a base-10 decimal lexeme. Never round, convert unit/currency,
// interpret missing values as zero, or run this through binary floating point.
function exactDecimal(raw: unknown): string {
  const parts =
    typeof raw === 'string' && /^(-?)(0|[1-9][0-9]{0,29})(?:\.([0-9]{1,18}))?$/.exec(raw);
  if (!parts) fail('EVIDENCE_CLAIM_UNSUPPORTED');
  const fraction = (parts[3] ?? '').replace(/0+$/, '');
  if (parts[2] === '0' && !fraction) return '0';
  return parts[1] + parts[2] + (fraction ? '.' + fraction : '');
}

function readLocator(input: unknown): Locator {
  if (
    !exact(input, ['sourceId', 'resultRef', 'line']) ||
    typeof input.sourceId !== 'string' ||
    !input.sourceId.length ||
    input.sourceId.length > 200 ||
    /[\p{Cc}\p{Cf}]/u.test(input.sourceId) ||
    typeof input.resultRef !== 'string' ||
    !/^result:sha256:[a-f0-9]{64}$/.test(input.resultRef) ||
    typeof input.line !== 'number' ||
    !Number.isSafeInteger(input.line) ||
    input.line < 1 ||
    input.line > 65536
  )
    fail('EVIDENCE_LOCATOR_INVALID');
  return {
    sourceId: input.sourceId,
    resultRef: input.resultRef as ResultRef<'result'>,
    line: input.line
  };
}

function readClaim(line: string | undefined) {
  if (!line || Buffer.byteLength(line) > 3000) fail('EVIDENCE_CLAIM_UNSUPPORTED');
  let input: unknown;
  try {
    input = JSON.parse(line);
  } catch {
    fail('EVIDENCE_CLAIM_UNSUPPORTED');
  }
  if (
    !exact(input, scopeKeys) ||
    input.schemaVersion !== 'evidence-numeric-claim@1' ||
    !labels.every((key) => label(input[key])) ||
    !day(input.periodStart) ||
    !day(input.periodEnd) ||
    input.periodStart > input.periodEnd ||
    !instant(input.asOf) ||
    typeof input.currency !== 'string' ||
    !/^(?:[A-Z]{3}|none)$/.test(input.currency) ||
    typeof input.reportedValue !== 'string'
  )
    fail('EVIDENCE_CLAIM_UNSUPPORTED');
  // Require one literal, canonical JSON record. Reject duplicate keys, alternate
  // encodings and any extra field such as a proposed `supersedes`.
  const claim = {
    subject: input.subject as string,
    periodStart: input.periodStart,
    periodEnd: input.periodEnd,
    metric: input.metric as string,
    measurementBasis: input.measurementBasis as string,
    unit: input.unit as string,
    currency: input.currency,
    asOf: input.asOf,
    marketContext: input.marketContext as string,
    reportedValue: input.reportedValue
  } satisfies Claim;
  if (line !== JSON.stringify({ schemaVersion: 'evidence-numeric-claim@1', ...claim }))
    fail('EVIDENCE_CLAIM_UNSUPPORTED');
  return { claim, decimal: exactDecimal(claim.reportedValue), lineSha256: sha256(line) };
}

async function evidence(owner: EvidenceOwner, location: Locator) {
  let descriptor: SourceDescriptor;
  let source: StoredSource;
  try {
    descriptor = validateSourceDescriptor(await owner.resolve(location.sourceId));
    if (descriptor.sourceId !== location.sourceId || descriptor.resultRef !== location.resultRef)
      fail('EVIDENCE_SOURCE_UNAVAILABLE');
    source = await owner.read(location.resultRef);
    const identity = sourceDescriptor(source);
    if (
      source.derived === true ||
      sha256(source.text) !== descriptor.sha256 ||
      Object.entries(identity).some(
        ([key, value]) => descriptor[key as keyof SourceDescriptor] !== value
      )
    )
      fail('EVIDENCE_SOURCE_UNAVAILABLE');
  } catch {
    fail('EVIDENCE_SOURCE_UNAVAILABLE');
  }
  const { claim, decimal, lineSha256 } = readClaim(source.text.split(/\r?\n/)[location.line - 1]);
  const originalSha256 = source.pdf?.originalSha256 ?? source.web?.originalSha256 ?? null;
  return {
    decimal,
    observation: {
      claim,
      cite: {
        sourceId: descriptor.sourceId,
        resultRef: descriptor.resultRef,
        documentId: descriptor.documentId,
        sourceVersion: descriptor.version,
        page: descriptor.page,
        line: location.line,
        pageSha256: descriptor.sha256,
        lineSha256,
        resultRecordSha256: descriptor.recordSha256,
        originalSha256,
        ...(source.pdf ? { originalArtifactId: source.pdf.originalArtifactId } : {}),
        ...(source.web ? { url: source.web.finalUrl, retrievedAt: source.web.retrievedAt } : {})
      }
    }
  };
}

/**
 * Compare two explicitly selected literal numeric records in already-authorized
 * typed original sources. The host supplies the existing scoped ResultStore
 * reader; this is not an auth, source acquisition, extraction or write API.
 * The initial bounded record/locator supports no automatic issuer revision.
 * That would require retained authorized correction bytes, independently verified
 * issuer authority and a durable explicit link to the exact prior original version.
 * Hashes, newer dates and model notes do not authenticate that chain.
 */
export async function compareOriginalNumericEvidence(
  owner: EvidenceOwner,
  left: unknown,
  right: unknown
) {
  const a = readLocator(left),
    b = readLocator(right);
  const [l, r] = await Promise.all([evidence(owner, a), evidence(owner, b)]);
  const schemaVersion = 'evidence-comparison@1' as const;
  const { observation: first } = l,
    { observation: second } = r;
  const observations = [first, second] as const;
  const reasons: (Dimension | 'same-original')[] = dimensions.filter(
    (key) => first.claim[key] !== second.claim[key]
  );
  if (
    first.cite.originalSha256 !== null && second.cite.originalSha256 !== null
      ? first.cite.originalSha256 === second.cite.originalSha256
      : first.cite.documentId === second.cite.documentId &&
        first.cite.sourceVersion === second.cite.sourceVersion
  )
    reasons.push('same-original');
  if (reasons.length)
    return { schemaVersion, status: 'incomparable' as const, observations, reasons };
  if (l.decimal === r.decimal) return { schemaVersion, status: 'agreement' as const, observations };
  return {
    schemaVersion,
    status: 'unresolved-conflict' as const,
    resolution: 'no-verified-official-revision' as const,
    observations
  };
}

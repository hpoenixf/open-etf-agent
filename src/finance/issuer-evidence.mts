import { z } from 'zod';
import { sha256, validateSource } from '../artifacts/source.mts';
import { compareEtfSnapshots } from './etf-compare.mts';

// A single imported text page, not an assertion that a supplied URL is authentic.
const sheet = z
  .object({
    schemaVersion: z.literal('issuer-sheet@1'),
    origin: z
      .string()
      .max(512)
      .regex(/^https:\/\/[a-z0-9.-]+\/[A-Za-z0-9_./-]+$/),
    retrievedAt: z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
    synthetic: z.boolean(),
    snapshot: z
      .object({
        fundId: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
        shareClassId: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
        asOf: z.string()
      })
      .passthrough()
  })
  .strict();

function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}

function issuer(page: unknown, cutoff: string) {
  const {
    sourceId,
    documentId,
    page: number,
    version,
    text,
    sha256: digest
  } = validateSource(page);
  if (
    digest !== sha256(text) ||
    documentId !== 'text:' + digest ||
    version !== 'utf8-pages-v1:' + digest ||
    number !== 1 ||
    sourceId !== `${documentId}@${version}:p1`
  )
    fail('ETF_ORIGINAL_PAGE_REQUIRED');
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    fail('ETF_INVALID_ISSUER_SHEET');
  }
  const parsed = sheet.safeParse(value);
  // Canonical wire text rejects repeated JSON keys and other lossy conversions.
  if (!parsed.success || JSON.stringify(value) !== text.trim()) fail('ETF_INVALID_ISSUER_SHEET');
  const { origin, retrievedAt, synthetic, snapshot } = parsed.data;
  if (
    !URL.canParse(origin) ||
    new URL(origin).href !== origin ||
    !Number.isFinite(Date.parse(retrievedAt)) ||
    new Date(retrievedAt).toISOString() !== retrievedAt ||
    snapshot.asOf > retrievedAt.slice(0, 10)
  )
    fail('ETF_INVALID_ISSUER_SHEET');
  if (retrievedAt.slice(0, 10) > cutoff) fail('ETF_SOURCE_AFTER_CUTOFF');
  return {
    citation: {
      sourceId,
      page: number,
      sha256: digest,
      origin,
      retrievedAt,
      synthetic,
      effectiveOn: snapshot.asOf,
      freshness: snapshot.asOf === cutoff ? ('on-cutoff' as const) : ('stale' as const)
    },
    snapshot
  };
}

type Comparison = ReturnType<typeof compareEtfSnapshots>;
type Metric = Comparison['fees' | 'holdings' | 'sectors' | 'returns'];

function describe(metric: Metric) {
  if (metric.status === 'missing') return 'Missing: ' + metric.missing.join(', ');
  if (metric.status === 'incomparable') return 'Not comparable: ' + metric.reason;
  if (metric.unit === 'decimal-return')
    return `left ${metric.left}, right ${metric.right}; difference ${metric.difference} (decimal return, ${metric.basis})`;
  if (!Array.isArray(metric.inputs))
    return `left ${metric.inputs.left} bps, right ${metric.inputs.right} bps; difference ${metric.value} bps (${metric.basis})`;
  return `${metric.value} bps`;
}

// Fixed semantics belong to the existing ETF comparator. No parsing of model prose,
// price lookup, forward filling, or field substitution is involved here.
export function compareIssuerPages(pages: readonly unknown[], start: string, asOf: string) {
  if (pages.length !== 2) fail('ETF_TWO_ISSUER_PAGES_REQUIRED');
  const [left, right] = pages.map((page) => issuer(page, asOf));
  if (
    left.citation.origin === right.citation.origin ||
    left.snapshot.fundId === right.snapshot.fundId ||
    left.citation.synthetic !== right.citation.synthetic
  )
    fail('ETF_DISTINCT_PAIR_REQUIRED');
  let comparison: Comparison;
  try {
    comparison = compareEtfSnapshots(left.snapshot, right.snapshot, { start, end: asOf });
  } catch {
    fail('ETF_INVALID_SNAPSHOT_OR_WINDOW');
  }
  const citations = [left.citation, right.citation];
  const sources = citations.map((c, i) => {
    const snapshot = comparison.snapshots[i];
    const warning = c.freshness === 'stale' ? ' (stale; not carried forward)' : '';
    return [
      `[${i + 1}] ${snapshot.fundId} / ${snapshot.shareClassId} (${snapshot.currency})`,
      `Effective ${c.effectiveOn}${warning}, retrieved ${c.retrievedAt}.`,
      c.origin,
      c.sourceId
    ].join('\n');
  });
  const notice = left.citation.synthetic
    ? 'Synthetic issuer documents.'
    : 'User-supplied issuer extracts; origin not independently verified.';
  const text =
    [
      '# ETF comparison',
      `${notice} Cutoff ${asOf} (inclusive UTC); no live prices.`,
      'Left [1] vs right [2]. Differences are left minus right. 100 bps = 1 percentage point. ' +
        'Overlap sums the smaller weights for matching identifiers on complete, aligned snapshots. ' +
        `Returns use exact endpoints (${start} to ${asOf}), end / start - 1.`,
      `Annual fees: ${describe(comparison.fees)} [1] [2]`,
      `Holdings overlap: ${describe(comparison.holdings)} [1] [2]`,
      `Sector overlap: ${describe(comparison.sectors)} [1] [2]`,
      `Returns: ${describe(comparison.returns)} [1] [2]`,
      '## Issuer pages',
      ...sources
    ].join('\n\n') + '\n';
  return { text, citations, comparison };
}

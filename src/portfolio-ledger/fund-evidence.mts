import { z } from 'zod';
import { decimal, isDay, portfolioLookThrough, roundRatio, SCALE } from './model.mts';
import type { createPortfolioLedger } from './store.mts';

const code = z.string().regex(/^\d{6}$/);
const day = z.string().refine(isDay);
const controls = z.strictObject({
  versionId: z.string().regex(/^portfolio:[a-f0-9]{64}$/),
  on: day,
  knownBy: day,
  external: z.boolean().default(false)
});
const report = z.strictObject({
  fundCode: code,
  asOf: day,
  disclosedOn: day,
  sourceId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,199}$/),
  // Only one representation of a feeder is eligible. Nested fund legs
  // stay unmapped unless a separately verified flattened report is supplied.
  representation: z.enum(['direct', 'flattened']),
  holdings: z
    .array(
      z.strictObject({
        asset: z.enum(['stock', 'fund']),
        security: z.string().regex(/^[A-Z0-9][A-Z0-9_.:-]{0,63}$/),
        weightBps: z.number().int().min(1).max(10000)
      })
    )
    .max(128)
});
const evidence = z.strictObject({
  fundCode: code,
  report: report.nullable(),
  nav: z.unknown().optional(),
  identity: z
    .strictObject({
      market: z.enum(['CN-OTC', 'SSE', 'SZSE']),
      code,
      shareClass: z.string().nullable()
    })
    .optional()
});
type Evidence = z.infer<typeof evidence>;
type Query = Readonly<{ fundCode: string; holdingsAsOf: string; on: string; knownBy: string }>;
type Host<C> = {
  ledger: Pick<ReturnType<typeof createPortfolioLedger<C>>, 'readConfirmed'>;
  local?: unknown;
  readPublic?: (query: Query) => Promise<unknown>;
};

function eligible(row: Evidence, cutoff: string) {
  const item = row.report;
  if (
    !item ||
    item.fundCode !== row.fundCode ||
    item.disclosedOn > cutoff ||
    item.asOf > item.disclosedOn
  )
    return null;
  const keys = new Set(item.holdings.map((h) => h.security));
  if (
    keys.size !== item.holdings.length ||
    item.holdings.reduce((n, h) => n + h.weightBps, 0) > 10000 ||
    (item.representation === 'flattened' && item.holdings.some((h) => h.asset === 'fund'))
  )
    return null;
  const { fundCode, asOf, disclosedOn, sourceId } = item;
  return {
    fundCode,
    asOf,
    disclosedOn,
    sourceId,
    exposures: item.holdings
      .filter((h) => h.asset === 'stock')
      .map((h) => ({ assetId: h.security, weightBps: h.weightBps, industryId: null }))
  };
}
async function quote(row: Evidence, query: Query) {
  if (!row.identity || row.identity.code !== row.fundCode || !row.nav)
    return { status: 'missing' as const };
  try {
    const { selectFundObservation } = await import('@fundlix/data');
    const result = selectFundObservation(
      { fund: row.identity, metric: 'unit-nav', on: query.on, knownBy: query.knownBy },
      [row.nav]
    );
    const nav = result.observation;
    if (result.status !== 'available' || !nav?.value) return { status: result.reason ?? 'missing' };
    if (
      nav.currency !== 'CNY' ||
      nav.source.identityEvidence === 'request-only' ||
      !nav.disclosedOn ||
      nav.retrievedAt.slice(0, 10) > query.knownBy ||
      decimal(nav.value) <= 0n
    )
      return { status: 'unverified' };
    return {
      status: 'available',
      value: nav.value,
      date: nav.observedOn,
      disclosedOn: nav.disclosedOn,
      provider: nav.source.provider
    };
  } catch {
    return { status: 'unverified' };
  }
}

// A trusted owner host supplies the reader. The payload cannot provide a URL,
// credential, provider or mapping callback. The private snapshot never leaves it.
export async function reviewFundEvidence<C>(host: Host<C>, context: C, raw: unknown) {
  const request = controls.parse(raw);
  const selection = await host.ledger.readConfirmed(context, request.versionId);
  if (selection.status !== 'available') return selection;
  const { input, versionId } = selection.version;
  if (request.on < input.asOf || request.knownBy < request.on) throw Error('INVALID_FUND_CUTOFF');
  const supplied = evidence
    .array()
    .max(512)
    .parse(host.local ?? []);
  const records = new Map(supplied.map((row) => [row.fundCode, row]));
  if (records.size !== supplied.length) throw Error('AMBIGUOUS_FUND_EVIDENCE');
  const funds = new Map<string, { value: number; shares: bigint | null }>();
  for (const account of input.accounts)
    for (const row of account.positions) {
      const current = funds.get(row.fundCode) ?? { value: 0, shares: 0n };
      current.value += row.valueCents ?? 0;
      current.shares =
        current.shares === null || row.units === null ? null : current.shares + decimal(row.units);
      funds.set(row.fundCode, current);
    }
  const reports = [],
    valuations = [],
    unmapped: string[] = [];
  for (const [fundCode, { shares }] of funds) {
    const query = Object.freeze({
      fundCode,
      holdingsAsOf: input.asOf,
      on: request.on,
      knownBy: request.knownBy
    });
    let row = records.get(fundCode);
    if (request.external === true && host.readPublic) {
      // Never combine sources or silently fall back across a failed lookup.
      try {
        row = evidence.parse(await host.readPublic(query));
      } catch {
        row = undefined;
      }
    }
    if (row?.fundCode !== fundCode) row = undefined;
    const item = row && eligible(row, input.asOf);
    if (item) reports.push(item);
    else unmapped.push(fundCode);
    const nav = row ? await quote(row, query) : { status: 'missing' };
    let valueCents: number | null = null;
    if (shares !== null && nav.value) {
      try {
        valueCents = roundRatio(shares * decimal(nav.value) * 100n, SCALE * SCALE);
      } catch {
        valueCents = null;
      }
    }
    valuations.push({ fundCode, nav, valueCents, missingShares: shares === null });
  }
  const projection = portfolioLookThrough(input, versionId, reports);
  const total = projection.reconciliation.knownTotalCents;
  const contributions = reports.flatMap((r) =>
    r.exposures.flatMap((e) => {
      const value = funds.get(r.fundCode)!.value;
      return !value || !total
        ? []
        : [
            {
              fundCode: r.fundCode,
              asOf: r.asOf,
              disclosedOn: r.disclosedOn,
              assetId: e.assetId,
              withinFundBps: e.weightBps,
              contributionBps: roundRatio(BigInt(value) * BigInt(e.weightBps), BigInt(total))
            }
          ];
    })
  );
  return {
    status: 'reviewed' as const,
    versionId,
    holdingsAsOf: input.asOf,
    on: request.on,
    knownBy: request.knownBy,
    basis: 'periodic-disclosure-on-known-statement-values',
    projection,
    contributions,
    unmapped,
    valuations
  };
}

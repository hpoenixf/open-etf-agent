import { projectFundStatement } from '../owner-portfolio-snapshot.mjs';

export interface FundHolding {
  fundCode: string;
  bucket: string;
  valueCents: number;
  navDate: string;
}
export interface FundStatement {
  schemaVersion: 'fund-valuation-statement@1';
  asOf: string;
  currency: 'CNY';
  declaredTotalCents: number;
  holdings: FundHolding[];
}
interface Exposure {
  assetId: string;
  weightBps: number;
}
interface Evidence {
  asOf: string;
  exposures: Exposure[];
  weight: number;
}

const isRecord = (x: unknown): x is Record<string, unknown> =>
  x !== null && typeof x === 'object' && !Array.isArray(x);
const isList = (x: unknown): x is unknown[] => Array.isArray(x);
const day = (s: unknown): s is string =>
  typeof s === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s;
const code = (x: unknown): x is string => typeof x === 'string' && /^\d{6}$/.test(x);
const symbol = (x: unknown): x is string =>
  typeof x === 'string' && /^[A-Z0-9][A-Z0-9_.:-]{0,63}$/.test(x);
const sortText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
function reject(): never {
  throw new Error('INVALID_PORTFOLIO_COMPOSITION');
}

// Pure offline projection over a validated statement and preloaded composition
// evidence. The trusted host must authorize before reading either local source.
// No fetch, runtime credentials, private input rows or fund IDs leave this function.
export function projectPortfolioLookThrough(raw: unknown, compositions: unknown) {
  const { valuation } = projectFundStatement(raw);
  // The existing statement owner validates every field, the date range and the total.
  const statement = raw as FundStatement;
  if (!isList(compositions) || compositions.length > 512) reject();
  const evidence = new Map<string, Evidence>();
  for (const row of compositions) {
    if (
      !isRecord(row) ||
      !code(row.fundCode) ||
      !day(row.asOf) ||
      row.asOf > statement.asOf ||
      evidence.has(row.fundCode) ||
      !isList(row.exposures) ||
      row.exposures.length > 128
    )
      reject();
    let weight = 0;
    const seen = new Set<string>();
    const exposures: Exposure[] = [];
    for (const item of row.exposures) {
      if (
        !isRecord(item) ||
        !symbol(item.assetId) ||
        seen.has(item.assetId) ||
        typeof item.weightBps !== 'number' ||
        !Number.isInteger(item.weightBps) ||
        item.weightBps < 1 ||
        item.weightBps > 10000
      )
        reject();
      seen.add(item.assetId);
      exposures.push({ assetId: item.assetId, weightBps: item.weightBps });
      weight += item.weightBps;
    }
    if (weight > 10000) reject();
    evidence.set(row.fundCode, { asOf: row.asOf, exposures, weight });
  }
  const denominator = BigInt(statement.declaredTotalCents),
    amounts = new Map<string, bigint>(),
    dates = new Set<string>();
  let unmapped = 0n,
    undisclosed = 0n;
  for (const row of statement.holdings) {
    const value = BigInt(row.valueCents),
      c = evidence.get(row.fundCode);
    if (!c) {
      unmapped += value * 10000n;
      continue;
    }
    if (c.weight) dates.add(c.asOf);
    undisclosed += value * BigInt(10000 - c.weight);
    for (const e of c.exposures)
      amounts.set(e.assetId, (amounts.get(e.assetId) ?? 0n) + value * BigInt(e.weightBps));
  }
  // Round the entire distribution together; never inflate coverage by
  // normalizing disclosures to 100% or dropping missing holdings.
  const shares = [
    ...Array.from(amounts, ([id, n]) => ({ id, n })),
    { id: '~undisclosed', n: undisclosed },
    { id: '~unmapped', n: unmapped }
  ]
    .map(({ id, n }) => ({ id, bps: Number(n / denominator), remainder: n % denominator }))
    .sort((a, b) =>
      a.remainder === b.remainder ? sortText(a.id, b.id) : a.remainder > b.remainder ? -1 : 1
    );
  const deficit = 10000 - shares.reduce((sum, e) => sum + e.bps, 0);
  for (let i = 0; i < deficit; i++) shares[i].bps++;
  const unmappedShare = shares.find((x) => x.id === '~unmapped');
  const undisclosedShare = shares.find((x) => x.id === '~undisclosed');
  if (!unmappedShare || !undisclosedShare) reject();
  const missing = unmappedShare.bps;
  const partial = undisclosedShare.bps;
  const asOf = [...dates].sort(sortText);
  const exposures = shares
    .filter((x) => !x.id.startsWith('~'))
    .sort((a, b) => b.bps - a.bps || sortText(a.id, b.id))
    .map(({ id, bps }) => ({ assetId: id, weightBps: bps }));
  return {
    schemaVersion: 'portfolio-look-through@1' as const,
    holdingsAsOf: statement.asOf,
    navDates: {
      earliest: valuation.earliestNavDate as string,
      latest: valuation.latestNavDate as string,
      mixed: valuation.mixedNavDates
    },
    compositionDates: { earliest: asOf[0] ?? null, latest: asOf.at(-1) ?? null },
    coverage: {
      mappedBps: 10000 - missing - partial,
      unmappedFundBps: missing,
      undisclosedWithinMappedFundsBps: partial
    },
    exposures
  };
}

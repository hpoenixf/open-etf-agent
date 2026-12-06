import { projectFundStatement } from '../owner-portfolio-snapshot.mjs';

const day = (s) =>
  typeof s === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s;
const code = (x) => typeof x === 'string' && /^\d{6}$/.test(x);
const symbol = (x) => typeof x === 'string' && /^[A-Z0-9][A-Z0-9_.:-]{0,63}$/.test(x);
const sortText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const reject = () => {
  throw new Error('INVALID_PORTFOLIO_COMPOSITION');
};

// Pure offline projection over a validated statement and preloaded composition
// evidence. The trusted host must authorize before reading either local source.
// No fetch, runtime credentials, private input rows or fund IDs leave this function.
export function projectPortfolioLookThrough(statement, compositions) {
  const { valuation } = projectFundStatement(statement);
  if (!Array.isArray(compositions) || compositions.length > 512) reject();
  const evidence = new Map();
  for (const row of compositions) {
    if (
      !code(row?.fundCode) ||
      !day(row.asOf) ||
      row.asOf > statement.asOf ||
      evidence.has(row.fundCode) ||
      !Array.isArray(row.exposures) ||
      row.exposures.length > 128
    )
      reject();
    let weight = 0;
    const seen = new Set();
    for (const item of row.exposures) {
      if (
        !symbol(item?.assetId) ||
        seen.has(item.assetId) ||
        !Number.isInteger(item.weightBps) ||
        item.weightBps < 1 ||
        item.weightBps > 10000
      )
        reject();
      seen.add(item.assetId);
      weight += item.weightBps;
    }
    if (weight > 10000) reject();
    evidence.set(row.fundCode, { asOf: row.asOf, exposures: row.exposures, weight });
  }
  const denominator = BigInt(statement.declaredTotalCents),
    amounts = new Map(),
    dates = new Set();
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
  const missing = shares.find((x) => x.id === '~unmapped').bps;
  const partial = shares.find((x) => x.id === '~undisclosed').bps;
  const asOf = [...dates].sort(sortText);
  const exposures = shares
    .filter((x) => !x.id.startsWith('~'))
    .sort((a, b) => b.bps - a.bps || sortText(a.id, b.id))
    .map(({ id, bps }) => ({ assetId: id, weightBps: bps }));
  return {
    schemaVersion: 'portfolio-look-through@1',
    holdingsAsOf: statement.asOf,
    navDates: {
      earliest: valuation.earliestNavDate,
      latest: valuation.latestNavDate,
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

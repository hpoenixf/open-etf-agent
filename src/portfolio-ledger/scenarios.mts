import { createHash } from 'node:crypto';
import { z } from 'zod';
import { projectPortfolioLookThrough } from './portfolio-look-through.mjs';
import { projectFundStatement } from '../owner-portfolio-snapshot.mjs';

interface Statement {
  asOf: string;
  currency: 'CNY';
  declaredTotalCents: number;
  holdings: { fundCode: string; valueCents: number }[];
}
interface Composition {
  fundCode: string;
  exposures: { assetId: string; weightBps: number }[];
}
interface Uncovered {
  reason: string;
  weightBps: number;
  valueCents: number;
  assetId?: string;
  label?: string;
  fundCodes?: string[];
  holdings?: { fundCode: string }[];
}
const sortText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const tidy = (v: number) => (Object.is(v, -0) ? 0 : v);
const rounded = (v: number) => tidy(Math.round(v * 1e6) / 1e6);
const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
function reject(code: string): never {
  throw new Error(code);
}
const id = z.string().regex(/^[A-Z0-9][A-Z0-9_.:-]{0,63}$/);
const currency = z.string().regex(/^[A-Z]{3}$/);
const phrase = (n: number) =>
  z
    .string()
    .max(n)
    .refine((v) => v.trim().length > 0 && !/[\u0000-\u001f]/.test(v));
const magnitude = z.int().min(-10000).max(100000);
const scenario = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/),
  name: phrase(160),
  equityBps: magnitude,
  goldBps: magnitude,
  rateBps: z.int().min(-5000).max(5000),
  fxBps: z
    .record(currency, magnitude)
    .refine((v) => Object.keys(v).length <= 32 && (v.CNY ?? 0) === 0),
  note: phrase(1000).optional()
});
const scenariosShape = z
  .array(scenario)
  .min(1)
  .max(20)
  .refine((v) => new Set(v.map((x) => x.id)).size === v.length);
const factor = z.strictObject({
  assetId: id,
  assetClass: z.enum(['equity', 'gold', 'bond', 'cash', 'other']),
  currency,
  asOf: z.iso.date(),
  source: phrase(512),
  label: phrase(160).optional(),
  modifiedDurationYears: z.number().min(0).max(100).nullish()
});
const factorsShape = z.array(factor).max(4096);
type Scenario = z.infer<typeof scenario>;
type Factor = z.infer<typeof factor>;
type Exposure = { assetId: string; weightBps: number; valueCents: number; fundCodes: string[] };
type LookThrough = {
  exposures: { assetId: string; weightBps: number }[];
  coverage: { unmappedFundBps: number; undisclosedWithinMappedFundsBps: number };
  compositionDates: { earliest: string | null; latest: string | null };
};
type Shock = { reason: string } | { local: bigint; fx: bigint; den: bigint };
const BPS = 10000n;
// A JSON duration like 1.25 is a decimal assumption, not a binary money amount.
function decimalRatio(value: number): [bigint, bigint] {
  const [mantissa, ex = '0'] = String(value).split('e'),
    [whole, fraction = ''] = mantissa.split('.');
  const scale = fraction.length - Number(ex),
    digits = BigInt(whole + fraction);
  return scale >= 0 ? [digits, 10n ** BigInt(scale)] : [digits * 10n ** BigInt(-scale), 1n];
}
function roundCents(n: bigint, d: bigint): number {
  const sign = n < 0n ? -1n : 1n;
  return Number(sign * ((sign * n + d / 2n) / d));
}

function validateFactors(input: unknown, asOf: string) {
  const result = factorsShape.safeParse(input);
  if (!result.success) reject('INVALID_PORTFOLIO_FACTORS');
  const map = new Map<string, Factor>();
  for (const row of result.data) {
    if (map.has(row.assetId) || row.asOf > asOf) reject('INVALID_PORTFOLIO_FACTORS');
    map.set(row.assetId, row);
  }
  return map;
}
export function validatePortfolioScenarios(input: unknown) {
  const r = scenariosShape.safeParse(input);
  if (!r.success) reject('INVALID_PORTFOLIO_SCENARIOS');
  return r.data;
}
// Keep the existing projection as the validation / exposure contract. Allocate
// statement cents only once; this preserves the exact stated total while the
// existing look-through keeps its stable 10,000 bps rounding and missing slices.
function valuedExposures(
  statement: Statement,
  compositions: Composition[],
  lookThrough: LookThrough
): { exposures: Exposure[]; uncovered: Uncovered[] } {
  const evidence = new Map(compositions.map((row) => [row.fundCode, row]));
  const amounts = new Map<string, bigint>(),
    fundCodes = new Map<string, Set<string>>(),
    unmapped: { fundCode: string; valueCents: number }[] = [],
    undisclosed: { fundCode: string; undisclosedWeightBps: number }[] = [];
  let unmappedN = 0n,
    undisclosedN = 0n;
  for (const holding of statement.holdings) {
    const composition = evidence.get(holding.fundCode),
      value = BigInt(holding.valueCents);
    if (!composition) {
      unmappedN += value * 10000n;
      unmapped.push({ fundCode: holding.fundCode, valueCents: holding.valueCents });
      continue;
    }
    let mappedBps = 0;
    for (const item of composition.exposures) {
      mappedBps += item.weightBps;
      amounts.set(item.assetId, (amounts.get(item.assetId) ?? 0n) + value * BigInt(item.weightBps));
      if (!fundCodes.has(item.assetId)) fundCodes.set(item.assetId, new Set());
      fundCodes.get(item.assetId)!.add(holding.fundCode);
    }
    if (mappedBps < 10000) {
      undisclosedN += value * BigInt(10000 - mappedBps);
      undisclosed.push({ fundCode: holding.fundCode, undisclosedWeightBps: 10000 - mappedBps });
    }
  }
  const shares = [...amounts].map(([id, n]) => ({ id, n, valueCents: 0, remainder: 0n }));
  shares.push(
    { id: '~unmapped', n: unmappedN, valueCents: 0, remainder: 0n },
    { id: '~undisclosed', n: undisclosedN, valueCents: 0, remainder: 0n }
  );
  for (const row of shares) {
    row.valueCents = Number(row.n / 10000n);
    row.remainder = row.n % 10000n;
  }
  shares.sort((a, b) =>
    a.remainder === b.remainder ? sortText(a.id, b.id) : a.remainder > b.remainder ? -1 : 1
  );
  const remaining =
    statement.declaredTotalCents - shares.reduce((sum, row) => sum + row.valueCents, 0);
  for (let i = 0; i < remaining; i++) shares[i].valueCents++;
  const values = new Map(shares.map((row) => [row.id, row.valueCents]));
  return {
    exposures: lookThrough.exposures.map((row) => ({
      ...row,
      valueCents: values.get(row.assetId)!,
      fundCodes: [...fundCodes.get(row.assetId)!].sort(sortText)
    })),
    uncovered: [
      {
        reason: 'UNMAPPED_FUND',
        weightBps: lookThrough.coverage.unmappedFundBps,
        valueCents: values.get('~unmapped')!,
        holdings: unmapped
      },
      {
        reason: 'UNDISCLOSED_COMPOSITION',
        weightBps: lookThrough.coverage.undisclosedWithinMappedFundsBps,
        valueCents: values.get('~undisclosed')!,
        holdings: undisclosed
      }
    ].filter((row) => row.weightBps || row.valueCents || row.holdings.length)
  };
}

function shockFor(factor: Factor | undefined, scenario: Scenario): Shock {
  if (!factor) return { reason: 'MISSING_RISK_MAPPING' };
  let local = 0n,
    den = BPS;
  switch (factor.assetClass) {
    case 'equity':
      local = BigInt(scenario.equityBps);
      break;
    case 'gold':
      local = BigInt(scenario.goldBps);
      break;
    case 'cash':
      break;
    case 'bond': {
      if (scenario.rateBps !== 0 && factor.modifiedDurationYears == null)
        return { reason: 'MISSING_MODIFIED_DURATION' };
      const [duration, scale] = decimalRatio(factor.modifiedDurationYears ?? 0);
      local = -duration * BigInt(scenario.rateBps);
      den *= scale;
      break;
    }
    default:
      return { reason: 'UNSUPPORTED_ASSET_CLASS' };
  }
  if (local < -den) return { reason: 'DURATION_APPROXIMATION_OUT_OF_RANGE' };
  return { local, den, fx: BigInt(scenario.fxBps[factor.currency] ?? 0) };
}

export function analyzePortfolioScenarios(input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    reject('INVALID_PORTFOLIO_INPUT');
  const raw = input as Record<string, unknown>;
  // These two existing runtime validators own the source contracts; only narrow the inputs after both pass.
  const { valuation } = projectFundStatement(raw.statement);
  const lookThrough = projectPortfolioLookThrough(raw.statement, raw.compositions);
  const statement = raw.statement as Statement,
    compositions = raw.compositions as Composition[];
  const riskFactors = raw.riskFactors,
    scenarios = validatePortfolioScenarios(raw.scenarios);

  const factors = validateFactors(riskFactors, statement.asOf);

  const { exposures, uncovered } = valuedExposures(statement, compositions, lookThrough);
  const comparisons = scenarios.map((scenario) => {
    const contributions = [],
      missing = structuredClone(uncovered);
    for (const exposure of exposures) {
      const factor = factors.get(exposure.assetId),
        shock = shockFor(factor, scenario);
      if ('reason' in shock || !factor) {
        missing.push({
          ...exposure,
          label: factor?.label ?? exposure.assetId,
          reason: 'reason' in shock ? shock.reason : 'MISSING_RISK_MAPPING'
        });
        continue;
      }
      const evidence = {
        assetClass: factor.assetClass,
        currency: factor.currency,
        source: factor.source,
        factorsAsOf: factor.asOf,
        modifiedDurationYears: factor.modifiedDurationYears ?? null
      };
      const common = { ...exposure, label: factor?.label ?? exposure.assetId, ...evidence };
      // Round row totals to cents; the interaction residual closes the additive
      // attribution exactly after rounding, including the currency cross term.
      const { local, den, fx } = shock,
        value = BigInt(exposure.valueCents);
      const combined = local * BPS + den * fx + local * fx;
      const impactCents = roundCents(value * combined, den * BPS);
      const localImpactCents = roundCents(value * local, den);
      const fxImpactCents = roundCents(value * fx, BPS);
      contributions.push({
        ...common,
        impactCents,
        postScenarioValueCents: exposure.valueCents + impactCents,
        contributionBps: rounded((impactCents / statement.declaredTotalCents) * 10000),
        localReturnBps: roundCents(local * BPS * 1000000n, den) / 1e6,
        fxReturnBps: Number(fx),
        totalReturnBps: roundCents(combined * 1000000n, den) / 1e6,
        localImpactCents,
        fxImpactCents,
        interactionAndRoundingCents: impactCents - localImpactCents - fxImpactCents
      });
    }
    contributions.sort(
      (a, b) => Math.abs(b.impactCents) - Math.abs(a.impactCents) || sortText(a.assetId, b.assetId)
    );
    const knownImpactCents = contributions.reduce((sum, row) => sum + row.impactCents, 0);
    const calculatedValueCents = contributions.reduce((sum, row) => sum + row.valueCents, 0);
    const calculatedBps = contributions.reduce((sum, row) => sum + row.weightBps, 0);
    const full = missing.length === 0;
    return {
      id: scenario.id,
      name: scenario.name,
      assumptions: structuredClone(scenario),
      status: full ? 'complete' : contributions.length ? 'partial' : 'not-calculable',
      coverage: {
        calculatedBps,
        notCalculatedBps: 10000 - calculatedBps,
        calculatedValueCents,
        notCalculatedValueCents: statement.declaredTotalCents - calculatedValueCents
      },
      knownImpactCents,
      knownContributionBps: rounded((knownImpactCents / statement.declaredTotalCents) * 10000),
      portfolioImpactCents: full ? knownImpactCents : null,
      portfolioReturnBps: full
        ? rounded((knownImpactCents / statement.declaredTotalCents) * 10000)
        : null,
      postScenarioTotalCents: full ? statement.declaredTotalCents + knownImpactCents : null,
      contributions,
      uncovered: missing
    };
  });
  return {
    schemaVersion: 'portfolio-scenario-report@1',
    mode: 'read-only-scenario-estimate',
    currency: statement.currency,
    holdingsAsOf: statement.asOf,
    totalValueCents: statement.declaredTotalCents,
    valuation,
    lookThrough,
    inputHashes: {
      algorithm: 'sha256-of-JSON.stringify',
      statement: hash(statement),
      compositions: hash(compositions),
      riskFactors: hash(riskFactors),
      scenarios: hash(raw.scenarios)
    },
    methodology: {
      units:
        'Values: CNY cents. All shocks and contributions: basis points (100 bps = 1%). rateBps: absolute yield change.',
      exposure:
        'Existing fund statement and look-through. No renormalization of missing holdings; values allocated to cents with stable largest-remainder rounding.',
      equityAndGold:
        'User-declared asset-class shock is applied directly to local price. This is an assumption, not an estimated beta or forecast.',
      rates:
        'Bond local return = -modified duration in years × rateBps / 10000. Parallel yield shift; no convexity, carry, spread, default or optionality model.',
      currency:
        'CNY value return = (1 + local return) × (1 + FX return) - 1. FX is foreign currency value versus CNY; + means foreign currency strengthens. Currency absent from fxBps is explicitly unchanged.',
      missing:
        'Missing composition, factor mapping or required duration stays not calculable. Known contribution uses the entire stated portfolio as denominator. Full portfolio impact and final value remain null when any slice is unknown.',
      cash: 'Cash local price stays unchanged; a declared foreign-currency shock still applies. No income or interest accrual.',
      limitations:
        'Static stated holdings, no rebalancing, trades, taxes, fees or future cash flows. Dates and source descriptions are retained. No market-data or model calls.'
    },
    comparisons
  };
}

export type ScenarioReport = ReturnType<typeof analyzePortfolioScenarios>;

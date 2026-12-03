import {createHash} from 'node:crypto';
import {isAbsolute} from 'node:path';
import {projectFundStatement, readPrivatePortfolioJson} from './owner-portfolio-snapshot.mjs';
import {projectPortfolioLookThrough} from './portfolio-look-through.mjs';

const symbol = value => typeof value === 'string' && /^[A-Z0-9][A-Z0-9_.:-]{0,63}$/.test(value);
const day = value => typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const keys = (value, required, optional = []) => object(value) && required.every(key => Object.hasOwn(value, key)) &&
  Object.keys(value).every(key => [...required, ...optional].includes(key));
const text = (value, max = 512) => typeof value === 'string' && value.trim().length > 0 && value.length <= max && !/[\u0000-\u001f]/.test(value);
const sortText = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const tidy = value => Object.is(value, -0) ? 0 : value;
const rounded = value => tidy(Math.round(value * 1e6) / 1e6);
function reject(code) { throw Object.assign(new Error(code), {code}); }

export function validatePortfolioScenarios(scenarios) {
  if (!Array.isArray(scenarios) || !scenarios.length || scenarios.length > 20) reject('INVALID_PORTFOLIO_SCENARIOS');
  const seen = new Set();
  for (const scenario of scenarios) {
    if (!keys(scenario, ['id', 'name', 'equityBps', 'goldBps', 'rateBps', 'fxBps'], ['note']) ||
      typeof scenario.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(scenario.id) || seen.has(scenario.id) ||
      !text(scenario.name, 160) || scenario.note !== undefined && !text(scenario.note, 1000) ||
      !['equityBps', 'goldBps'].every(key => Number.isInteger(scenario[key]) && scenario[key] >= -10000 && scenario[key] <= 100000) ||
      !Number.isInteger(scenario.rateBps) || Math.abs(scenario.rateBps) > 5000 || !object(scenario.fxBps) ||
      Object.keys(scenario.fxBps).length > 32) reject('INVALID_PORTFOLIO_SCENARIOS');
    for (const [currency, shock] of Object.entries(scenario.fxBps)) {
      if (!/^[A-Z]{3}$/.test(currency) || !Number.isInteger(shock) || shock < -10000 || shock > 100000 ||
        currency === 'CNY' && shock !== 0) reject('INVALID_PORTFOLIO_SCENARIOS');
    }
    seen.add(scenario.id);
  }
  return scenarios;
}

function validateFactors(factors, asOf) {
  if (!Array.isArray(factors) || factors.length > 4096) reject('INVALID_PORTFOLIO_FACTORS');
  const result = new Map();
  for (const row of factors) {
    if (!keys(row, ['assetId', 'assetClass', 'currency', 'asOf', 'source'], ['label', 'modifiedDurationYears']) ||
      !symbol(row.assetId) || result.has(row.assetId) || !['equity', 'gold', 'bond', 'cash', 'other'].includes(row.assetClass) ||
      !/^[A-Z]{3}$/.test(row.currency) || !day(row.asOf) || row.asOf > asOf || !text(row.source) ||
      row.label !== undefined && !text(row.label, 160) || row.modifiedDurationYears != null &&
      (!Number.isFinite(row.modifiedDurationYears) || row.modifiedDurationYears < 0 || row.modifiedDurationYears > 100)) reject('INVALID_PORTFOLIO_FACTORS');
    result.set(row.assetId, row);
  }
  return result;
}

// Keep the existing projection as the validation / exposure contract. Allocate
// statement cents only once; this preserves the exact stated total while the
// existing look-through keeps its stable 10,000 bps rounding and missing slices.
function valuedExposures(statement, compositions, lookThrough) {
  const evidence = new Map(compositions.map(row => [row.fundCode, row]));
  const amounts = new Map(), fundCodes = new Map(), unmapped = [], undisclosed = [];
  let unmappedN = 0n, undisclosedN = 0n;
  for (const holding of statement.holdings) {
    const composition = evidence.get(holding.fundCode), value = BigInt(holding.valueCents);
    if (!composition) {
      unmappedN += value * 10000n;
      unmapped.push({fundCode: holding.fundCode, valueCents: holding.valueCents});
      continue;
    }
    let mappedBps = 0;
    for (const item of composition.exposures) {
      mappedBps += item.weightBps;
      amounts.set(item.assetId, (amounts.get(item.assetId) ?? 0n) + value * BigInt(item.weightBps));
      if (!fundCodes.has(item.assetId)) fundCodes.set(item.assetId, new Set());
      fundCodes.get(item.assetId).add(holding.fundCode);
    }
    if (mappedBps < 10000) {
      undisclosedN += value * BigInt(10000 - mappedBps);
      undisclosed.push({fundCode: holding.fundCode, undisclosedWeightBps: 10000 - mappedBps});
    }
  }
  const shares = [...amounts].map(([id, n]) => ({id, n}));
  shares.push({id: '~unmapped', n: unmappedN}, {id: '~undisclosed', n: undisclosedN});
  for (const row of shares) { row.valueCents = Number(row.n / 10000n); row.remainder = row.n % 10000n; }
  shares.sort((a, b) => a.remainder === b.remainder ? sortText(a.id, b.id) : a.remainder > b.remainder ? -1 : 1);
  const remaining = statement.declaredTotalCents - shares.reduce((sum, row) => sum + row.valueCents, 0);
  for (let i = 0; i < remaining; i++) shares[i].valueCents++;
  const values = new Map(shares.map(row => [row.id, row.valueCents]));
  return {
    exposures: lookThrough.exposures.map(row => ({...row, valueCents: values.get(row.assetId),
      fundCodes: [...fundCodes.get(row.assetId)].sort(sortText)})),
    uncovered: [
      {reason: 'UNMAPPED_FUND', weightBps: lookThrough.coverage.unmappedFundBps, valueCents: values.get('~unmapped'), holdings: unmapped},
      {reason: 'UNDISCLOSED_COMPOSITION', weightBps: lookThrough.coverage.undisclosedWithinMappedFundsBps,
        valueCents: values.get('~undisclosed'), holdings: undisclosed},
    ].filter(row => row.weightBps || row.valueCents || row.holdings.length),
  };
}

function shockFor(factor, scenario) {
  if (!factor) return {reason: 'MISSING_RISK_MAPPING'};
  let localReturn;
  if (factor.assetClass === 'equity') localReturn = scenario.equityBps / 10000;
  else if (factor.assetClass === 'gold') localReturn = scenario.goldBps / 10000;
  else if (factor.assetClass === 'cash') localReturn = 0;
  else if (factor.assetClass === 'bond') {
    if (scenario.rateBps !== 0 && factor.modifiedDurationYears == null) return {reason: 'MISSING_MODIFIED_DURATION'};
    localReturn = scenario.rateBps === 0 ? 0 : -factor.modifiedDurationYears * scenario.rateBps / 10000;
  } else return {reason: 'UNSUPPORTED_ASSET_CLASS'};
  if (localReturn < -1) return {reason: 'DURATION_APPROXIMATION_OUT_OF_RANGE'};
  const fxReturn = factor.currency === 'CNY' ? 0 : (scenario.fxBps[factor.currency] ?? 0) / 10000;
  return {localReturn, fxReturn, interactionReturn: localReturn * fxReturn,
    totalReturn: (1 + localReturn) * (1 + fxReturn) - 1};
}

export function analyzePortfolioScenarios({statement, compositions, riskFactors, scenarios}) {
  const {valuation} = projectFundStatement(statement);
  const lookThrough = projectPortfolioLookThrough(statement, compositions);
  const factors = validateFactors(riskFactors, statement.asOf);
  validatePortfolioScenarios(scenarios);
  const {exposures, uncovered} = valuedExposures(statement, compositions, lookThrough);
  const comparisons = scenarios.map(scenario => {
    const contributions = [], missing = structuredClone(uncovered);
    for (const exposure of exposures) {
      const factor = factors.get(exposure.assetId), shock = shockFor(factor, scenario);
      const evidence = factor ? {assetClass: factor.assetClass, currency: factor.currency, source: factor.source,
        factorsAsOf: factor.asOf, modifiedDurationYears: factor.modifiedDurationYears ?? null} : {};
      const common = {...exposure, label: factor?.label ?? exposure.assetId, ...evidence};
      if (shock.reason) { missing.push({...common, reason: shock.reason}); continue; }
      // Round row totals to cents; the interaction residual closes the additive
      // attribution exactly after rounding, including the currency cross term.
      const impactCents = tidy(Math.round(exposure.valueCents * shock.totalReturn));
      const localImpactCents = tidy(Math.round(exposure.valueCents * shock.localReturn));
      const fxImpactCents = tidy(Math.round(exposure.valueCents * shock.fxReturn));
      contributions.push({...common, impactCents, postScenarioValueCents: exposure.valueCents + impactCents,
        contributionBps: rounded(impactCents / statement.declaredTotalCents * 10000),
        localReturnBps: rounded(shock.localReturn * 10000), fxReturnBps: rounded(shock.fxReturn * 10000),
        totalReturnBps: rounded(shock.totalReturn * 10000), localImpactCents, fxImpactCents,
        interactionAndRoundingCents: impactCents - localImpactCents - fxImpactCents});
    }
    contributions.sort((a, b) => Math.abs(b.impactCents) - Math.abs(a.impactCents) || sortText(a.assetId, b.assetId));
    const knownImpactCents = contributions.reduce((sum, row) => sum + row.impactCents, 0);
    const calculatedValueCents = contributions.reduce((sum, row) => sum + row.valueCents, 0);
    const calculatedBps = contributions.reduce((sum, row) => sum + row.weightBps, 0);
    const full = missing.length === 0;
    return {id: scenario.id, name: scenario.name, assumptions: structuredClone(scenario),
      status: full ? 'complete' : contributions.length ? 'partial' : 'not-calculable',
      coverage: {calculatedBps, notCalculatedBps: 10000 - calculatedBps, calculatedValueCents,
        notCalculatedValueCents: statement.declaredTotalCents - calculatedValueCents},
      knownImpactCents, knownContributionBps: rounded(knownImpactCents / statement.declaredTotalCents * 10000),
      portfolioImpactCents: full ? knownImpactCents : null,
      portfolioReturnBps: full ? rounded(knownImpactCents / statement.declaredTotalCents * 10000) : null,
      postScenarioTotalCents: full ? statement.declaredTotalCents + knownImpactCents : null,
      contributions, uncovered: missing};
  });
  return {schemaVersion: 'portfolio-scenario-report@1', mode: 'read-only-scenario-estimate',
    currency: statement.currency, holdingsAsOf: statement.asOf, totalValueCents: statement.declaredTotalCents,
    valuation, lookThrough, inputHashes: {algorithm: 'sha256-of-JSON.stringify', statement: hash(statement),
      compositions: hash(compositions), riskFactors: hash(riskFactors), scenarios: hash(scenarios)},
    methodology: {
      units: 'Values: CNY cents. All shocks and contributions: basis points (100 bps = 1%). rateBps: absolute yield change.',
      exposure: 'Existing fund statement and look-through. No renormalization of missing holdings; values allocated to cents with stable largest-remainder rounding.',
      equityAndGold: 'User-declared asset-class shock is applied directly to local price. This is an assumption, not an estimated beta or forecast.',
      rates: 'Bond local return = -modified duration in years × rateBps / 10000. Parallel yield shift; no convexity, carry, spread, default or optionality model.',
      currency: 'CNY value return = (1 + local return) × (1 + FX return) - 1. FX is foreign currency value versus CNY; + means foreign currency strengthens. Currency absent from fxBps is explicitly unchanged.',
      missing: 'Missing composition, factor mapping or required duration stays not calculable. Known contribution uses the entire stated portfolio as denominator. Full portfolio impact and final value remain null when any slice is unknown.',
      cash: 'Cash local price stays unchanged; a declared foreign-currency shock still applies. No income or interest accrual.',
      limitations: 'Static stated holdings, no rebalancing, trades, taxes, fees or future cash flows. Dates and source descriptions are retained. No market-data or model calls.',
    }, comparisons};
}

// Trusted host composition only: all paths and authorization come from the
// host, never from an HTTP body, role header, model argument or template.
export function createOwnerPortfolioScenarioTool({authorize, snapshotFile, compositionFile, riskFactorsFile}) {
  if (typeof authorize !== 'function' || ![snapshotFile, compositionFile, riskFactorsFile].every(path => typeof path === 'string' && isAbsolute(path)))
    throw new TypeError('Trusted owner and absolute private sources are required');
  return async function portfolioScenarios(context, scenarios) {
    try { if (await authorize(context) !== 'owner') return {status: 'denied'}; }
    catch { return {status: 'denied'}; }
    validatePortfolioScenarios(scenarios);
    let statement, compositions, riskFactors;
    try {
      [statement, compositions, riskFactors] = await Promise.all([
        readPrivatePortfolioJson(snapshotFile), readPrivatePortfolioJson(compositionFile), readPrivatePortfolioJson(riskFactorsFile),
      ]);
      return {status: 'available', report: analyzePortfolioScenarios({statement, compositions, riskFactors, scenarios})};
    } catch { return {status: 'unavailable'}; }
  };
}

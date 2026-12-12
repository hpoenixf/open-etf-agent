import { createHash } from 'node:crypto';
import { projectFundStatement } from '../owner-portfolio-snapshot.mjs';
import {
  projectPortfolioLookThrough,
  type FundHolding,
  type FundStatement
} from './portfolio-look-through.mts';

export interface PortfolioPosition {
  fundCode: string;
  bucket: string;
  valueCents: number | null;
  units: string | null;
  nav: string | null;
  navDate: string | null;
}
export interface PortfolioAccount {
  accountId: string;
  complete: boolean;
  declaredTotalCents: number | null;
  positions: PortfolioPosition[];
}
export interface PortfolioInput {
  schemaVersion: 'portfolio-import@1';
  asOf: string;
  currency: 'CNY';
  complete: boolean;
  accounts: PortfolioAccount[];
}
export interface PortfolioVersion {
  versionId: string;
  input: PortfolioInput;
}
export interface PortfolioAnomaly {
  id: string;
  code: string;
  path: string;
  detail:
    | string
    | { statementCents: number; navCalculatedCents: number; residualCents: number }
    | { knownCents: number; declaredCents: number | null };
}
interface Disclosure {
  fundCode: string;
  asOf: string;
  disclosedOn: string;
  sourceId: string;
  exposures: { assetId: string; industryId: string | null; weightBps: number }[];
}
export type Dimension = 'asset' | 'industry';

const list = (x: unknown): x is unknown[] => Array.isArray(x);
const record = (x: unknown): x is Record<string, unknown> =>
  x !== null && typeof x === 'object' && !Array.isArray(x);

export const SCALE = 100_000_000n;
export const digest = (value: unknown) =>
  createHash('sha256')
    .update(typeof value === 'string' || Buffer.isBuffer(value) ? value : canonical(value))
    .digest('hex');
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object')
    return (
      '{' +
      Object.keys(value)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + canonical((value as Record<string, unknown>)[k]))
        .join(',') +
      '}'
    );
  return JSON.stringify(value);
}
export const isDay = (s: unknown): s is string =>
  typeof s === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s;
const text = (x: unknown, re: RegExp): x is string => typeof x === 'string' && re.test(x);
const cents = (x: unknown): x is number =>
  typeof x === 'number' && Number.isSafeInteger(x) && x >= 0 && x <= 100_000_000_000;
const keys = (x: unknown, names: string[]): x is Record<string, unknown> =>
  record(x) && Object.keys(x).sort().join(',') === [...names].sort().join(',');
function fail(code: string): never {
  throw new Error(code);
}
export function decimal(value: unknown) {
  if (!text(value, /^(?:0|[1-9]\d{0,11})(?:\.\d{1,8})?$/)) fail('INVALID_PORTFOLIO_DECIMAL');
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole) * SCALE + BigInt(fraction.padEnd(8, '0'));
}
export function formatDecimal(value: bigint) {
  const sign = value < 0n ? '-' : '';
  const a = value < 0n ? -value : value;
  return (
    sign +
    (a / SCALE).toString() +
    (a % SCALE ? '.' + (a % SCALE).toString().padStart(8, '0').replace(/0+$/, '') : '')
  );
}
export function roundRatio(numerator: bigint, denominator: bigint) {
  const sign = numerator < 0n ? -1n : 1n;
  const n = numerator < 0n ? -numerator : numerator;
  const result = sign * ((n + denominator / 2n) / denominator);
  const number = Number(result);
  if (!Number.isSafeInteger(number)) fail('PORTFOLIO_AMOUNT_OVERFLOW');
  return number;
}
const valueFrom = (units: string, nav: string) =>
  roundRatio(decimal(units) * decimal(nav) * 100n, SCALE * SCALE);
const sum = (values: (number | null)[]) =>
  roundRatio(
    values.reduce((a, b) => {
      if (b === null) fail('MISSING_PORTFOLIO_AMOUNT');
      return a + BigInt(b);
    }, 0n),
    1n
  );
const sort = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

// Legacy v1.0.14 statements are still validated by their original owner. The
// ledger adds explicit unknown shares/NAV, not an invented transaction history.
export function fromLegacyStatement(raw: unknown): PortfolioInput {
  projectFundStatement(raw);
  const statement = raw as FundStatement;
  return {
    schemaVersion: 'portfolio-import@1',
    asOf: statement.asOf,
    currency: 'CNY',
    complete: true,
    accounts: [
      {
        accountId: 'legacy-statement',
        complete: true,
        declaredTotalCents: statement.declaredTotalCents,
        positions: statement.holdings.map((row) => ({ ...row, units: null, nav: null }))
      }
    ]
  };
}

export function inspectPortfolioInput(raw: unknown) {
  const input =
    record(raw) && raw.schemaVersion === 'fund-valuation-statement@1'
      ? fromLegacyStatement(raw)
      : raw;
  if (
    !keys(input, ['schemaVersion', 'asOf', 'currency', 'complete', 'accounts']) ||
    input.schemaVersion !== 'portfolio-import@1' ||
    !isDay(input.asOf) ||
    input.currency !== 'CNY' ||
    typeof input.complete !== 'boolean' ||
    !list(input.accounts) ||
    !input.accounts.length ||
    input.accounts.length > 64
  )
    fail('INVALID_PORTFOLIO_INPUT');
  const asOf = input.asOf;
  const anomalies: PortfolioAnomaly[] = [],
    accountIds = new Set<string>();
  let count = 0;
  const note = (code: string, path: string, detail: PortfolioAnomaly['detail']) =>
    anomalies.push({ id: code + ':' + path, code, path, detail });
  if (!input.complete)
    note(
      'PARTIAL_PORTFOLIO',
      'portfolio',
      'Missing accounts are not interpreted as closed accounts.'
    );
  const accounts = input.accounts
    .map((account): PortfolioAccount => {
      if (
        !keys(account, ['accountId', 'complete', 'declaredTotalCents', 'positions']) ||
        !text(account.accountId, /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/) ||
        accountIds.has(account.accountId) ||
        typeof account.complete !== 'boolean' ||
        !(account.declaredTotalCents === null || cents(account.declaredTotalCents)) ||
        !list(account.positions) ||
        account.positions.length > 512
      )
        fail('INVALID_PORTFOLIO_ACCOUNT');
      accountIds.add(account.accountId);
      const codes = new Set<string>();
      if (!account.complete)
        note(
          'PARTIAL_ACCOUNT',
          account.accountId,
          'An absent position does not prove a zero balance.'
        );
      const positions = account.positions
        .map((row): PortfolioPosition => {
          if (
            !keys(row, ['fundCode', 'bucket', 'units', 'nav', 'navDate', 'valueCents']) ||
            !text(row.fundCode, /^\d{6}$/) ||
            codes.has(row.fundCode) ||
            !text(row.bucket, /^[a-z][a-z0-9-]{0,47}$/) ||
            !(row.valueCents === null || cents(row.valueCents)) ||
            !(row.navDate === null || (isDay(row.navDate) && row.navDate <= asOf))
          )
            fail('INVALID_PORTFOLIO_POSITION');
          const path = account.accountId + '/' + row.fundCode;
          codes.add(row.fundCode);
          if (++count > 1024) fail('PORTFOLIO_TOO_LARGE');
          const units = row.units === null ? null : formatDecimal(decimal(row.units));
          const nav = row.nav === null ? null : formatDecimal(decimal(row.nav));
          if (nav !== null && (decimal(nav) === 0n || row.navDate === null))
            fail('INVALID_PORTFOLIO_NAV');
          if (units === null)
            note('MISSING_UNITS', path, 'Share-change attribution is unavailable.');
          if (nav === null)
            note(
              'MISSING_NAV',
              path,
              'Statement value may be known; valuation attribution is unavailable.'
            );
          if (row.valueCents === null)
            note(
              'MISSING_VALUE',
              path,
              'Keep this amount unknown; it is excluded from known-value totals.'
            );
          if (nav !== null && row.navDate !== null && row.navDate < asOf)
            note('DATED_NAV', path, 'NAV predates the holdings snapshot.');
          if (row.valueCents !== null && units !== null && nav !== null) {
            const calculated = valueFrom(units, nav),
              residual = row.valueCents - calculated;
            if (residual !== 0)
              note('VALUATION_RESIDUAL', path, {
                statementCents: row.valueCents,
                navCalculatedCents: calculated,
                residualCents: residual
              });
          }
          const { fundCode, bucket, navDate, valueCents } = row;
          return { ...row, fundCode, bucket, units, nav, navDate, valueCents };
        })
        .sort((a, b) => sort(a.fundCode, b.fundCode));
      const known = sum(positions.map((row) => row.valueCents ?? 0)),
        missing = positions.filter((row) => row.valueCents === null).length;
      if (
        account.declaredTotalCents !== null &&
        ((!missing && known !== account.declaredTotalCents) ||
          (missing && known > account.declaredTotalCents))
      )
        fail('PORTFOLIO_TOTAL_MISMATCH');
      if (account.declaredTotalCents === null)
        note(
          'MISSING_DECLARED_TOTAL',
          account.accountId,
          'Only the sum of known position values is available.'
        );
      if (missing)
        note('INCOMPLETE_RECONCILIATION', account.accountId, {
          knownCents: known,
          declaredCents: account.declaredTotalCents
        });
      const { accountId, complete, declaredTotalCents } = account;
      return { ...account, accountId, complete, declaredTotalCents, positions };
    })
    .sort((a, b) => sort(a.accountId, b.accountId));
  const { schemaVersion, currency, complete } = input;
  const normalized: PortfolioInput = {
    ...input,
    schemaVersion,
    asOf,
    currency,
    complete,
    accounts
  };
  const buckets = new Map<string, string>();
  for (const account of accounts)
    for (const row of account.positions) {
      if (buckets.has(row.fundCode) && buckets.get(row.fundCode) !== row.bucket)
        fail('PORTFOLIO_BUCKET_CONFLICT');
      buckets.set(row.fundCode, row.bucket);
    }
  const knownTotalCents = sum(accounts.flatMap((a) => a.positions.map((p) => p.valueCents ?? 0)));
  if (!Number.isSafeInteger(knownTotalCents) || knownTotalCents > 100_000_000_000)
    fail('PORTFOLIO_AMOUNT_OVERFLOW');
  anomalies.sort((a, b) => sort(a.id, b.id));
  return {
    schemaVersion: 'portfolio-preflight@1',
    input: normalized,
    inputSha256: digest(normalized),
    anomalies,
    reconciliation: reconcile(normalized)
  };
}

export function reconcile(input: PortfolioInput) {
  const accounts = input.accounts.map((a) => {
    const missingValues = a.positions.filter((p) => p.valueCents === null).length,
      knownCents = sum(a.positions.map((p) => p.valueCents ?? 0));
    return {
      accountId: a.accountId,
      knownCents,
      declaredCents: a.declaredTotalCents,
      missingValues,
      unallocatedCents: a.declaredTotalCents === null ? null : a.declaredTotalCents - knownCents,
      status: missingValues
        ? 'incomplete'
        : a.declaredTotalCents === null
          ? 'unverified'
          : 'reconciled'
    };
  });
  return {
    knownTotalCents: sum(accounts.map((a) => a.knownCents)),
    declaredTotalCents: accounts.every((a) => a.declaredCents !== null)
      ? sum(accounts.map((a) => a.declaredCents))
      : null,
    missingValues: sum(accounts.map((a) => a.missingValues)),
    status: accounts.every((a) => a.status === 'reconciled') ? 'reconciled' : 'incomplete',
    accounts
  };
}

export function rowEvidence(versionId: string, input: PortfolioInput) {
  return input.accounts.flatMap((a) =>
    a.positions.map((p) => ({
      accountId: a.accountId,
      ...p,
      citation: {
        versionId,
        rowId: a.accountId + '/' + p.fundCode,
        holdingsAsOf: input.asOf,
        navDate: p.navDate
      }
    }))
  );
}

// Aggregate overlapping funds before calling the exact v1.0.14 projection.
// Unknown valuation rows are retained in the ledger and force partial output.
export function statementForKnownValues(input: PortfolioInput): FundStatement | null {
  const funds = new Map<string, FundHolding>();
  for (const account of input.accounts)
    for (const row of account.positions) {
      if (row.valueCents === null || row.valueCents === 0) continue;
      const previous = funds.get(row.fundCode);
      if (previous) {
        previous.valueCents += row.valueCents;
        previous.navDate = [previous.navDate, row.navDate ?? input.asOf].sort()[0];
      } else
        funds.set(row.fundCode, {
          fundCode: row.fundCode,
          bucket: row.bucket,
          valueCents: row.valueCents,
          navDate: row.navDate ?? input.asOf
        });
    }
  const holdings = [...funds.values()].sort((a, b) => sort(a.fundCode, b.fundCode));
  return holdings.length
    ? {
        schemaVersion: 'fund-valuation-statement@1',
        asOf: input.asOf,
        currency: input.currency,
        declaredTotalCents: sum(holdings.map((r) => r.valueCents)),
        holdings
      }
    : null;
}
export function portfolioOverview(input: PortfolioInput, versionId: string) {
  const reconciliation = reconcile(input),
    statement = statementForKnownValues(input);
  const projected = statement ? projectFundStatement(statement) : null;
  const rows = rowEvidence(versionId, input);
  const complete =
    input.complete && input.accounts.every((a) => a.complete) && reconciliation.missingValues === 0;
  return {
    schemaVersion: 'portfolio-ledger-overview@1',
    versionId,
    asOf: input.asOf,
    currency: input.currency,
    complete,
    reconciliation,
    allocationBasis: complete ? 'complete-statement-value' : 'known-statement-value-only',
    allocation: complete ? (projected?.allocation ?? null) : null,
    knownValueAllocation: projected
      ? { ...projected.allocation, complete, basis: 'known-statement-value-only' }
      : null,
    navDates: [...new Set(rows.map((row) => row.navDate))].sort(),
    missingNav: rows.filter((r) => r.nav === null).length,
    missingUnits: rows.filter((r) => r.units === null).length,
    rows
  };
}

export function portfolioDiff(before: PortfolioVersion, after: PortfolioVersion) {
  if (before.input.asOf > after.input.asOf) fail('PORTFOLIO_DIFF_REVERSED');
  const rows = (record: PortfolioVersion) =>
    new Map(
      rowEvidence(record.versionId, record.input).map((r) => [r.accountId + '/' + r.fundCode, r])
    );
  const a = rows(before),
    b = rows(after),
    ids = [...new Set([...a.keys(), ...b.keys()])].sort();
  const absentIsZero = (record: PortfolioVersion, accountId: string) => {
    const account = record.input.accounts.find((x) => x.accountId === accountId);
    return account ? account.complete : record.input.complete;
  };
  const changes = ids.map((id) => {
    const from = a.get(id),
      to = b.get(id),
      accountId = from?.accountId ?? to?.accountId;
    if (accountId === undefined) fail('INVALID_PORTFOLIO_POSITION');
    const knownAbsentBefore = !from && absentIsZero(before, accountId),
      knownAbsentAfter = !to && absentIsZero(after, accountId);
    const q0 = from?.units ?? (knownAbsentBefore ? '0' : null),
      q1 = to?.units ?? (knownAbsentAfter ? '0' : null);
    const v0 = from ? from.valueCents : knownAbsentBefore ? 0 : null,
      v1 = to ? to.valueCents : knownAbsentAfter ? 0 : null;
    // No previous NAV for a newly opened position means attribution is unknown,
    // even when its statement delta can be computed exactly.
    const p0 = from?.nav ?? null,
      p1 = to?.nav ?? (knownAbsentAfter ? p0 : null);
    const totalDeltaCents = v0 === null || v1 === null ? null : v1 - v0;
    const shareDelta = q0 === null || q1 === null ? null : formatDecimal(decimal(q1) - decimal(q0));
    const comparable = [q0, q1, p0, p1].every((x) => x !== null) && totalDeltaCents !== null;
    let shareChangeCents = null,
      valuationChangeCents = null,
      residualChangeCents = null;
    if (comparable) {
      shareChangeCents = roundRatio(
        (decimal(q1) - decimal(q0)) * decimal(p0) * 100n,
        SCALE * SCALE
      );
      valuationChangeCents = roundRatio(
        decimal(q1) * (decimal(p1) - decimal(p0)) * 100n,
        SCALE * SCALE
      );
      residualChangeCents = roundRatio(
        BigInt(totalDeltaCents) - BigInt(shareChangeCents) - BigInt(valuationChangeCents),
        1n
      );
    }
    return {
      rowId: id,
      totalDeltaCents,
      shareDelta,
      shareChangeCents,
      valuationChangeCents,
      residualChangeCents,
      attribution: comparable ? 'reconciled' : 'unavailable',
      cashFlow: 'not-established-by-snapshots',
      reason: comparable
        ? null
        : (!from && !knownAbsentBefore) || (!to && !knownAbsentAfter)
          ? 'incomplete-snapshot'
          : 'missing-shares-nav-or-value',
      before: from?.citation ?? {
        versionId: before.versionId,
        absence: knownAbsentBefore ? 'known-zero' : 'unknown'
      },
      after: to?.citation ?? {
        versionId: after.versionId,
        absence: knownAbsentAfter ? 'known-zero' : 'unknown'
      }
    };
  });
  const completeScope = [before.input, after.input].every(
    (input) => input.complete && input.accounts.every((account) => account.complete)
  );
  const knownAttributionComplete = changes.every((r) => r.attribution === 'reconciled');
  const fullyAttributed = completeScope && knownAttributionComplete,
    knownDeltas = changes.filter((r) => r.totalDeltaCents !== null);
  return {
    schemaVersion: 'portfolio-ledger-diff@1',
    beforeVersionId: before.versionId,
    afterVersionId: after.versionId,
    beforeAsOf: before.input.asOf,
    afterAsOf: after.input.asOf,
    convention: 'share-change-at-opening-nav; price-change-on-closing-shares; residual-explicit',
    scope: completeScope ? 'complete-portfolio' : 'known-positions-only',
    totalDeltaCents:
      completeScope && knownDeltas.length === changes.length
        ? sum(knownDeltas.map((r) => r.totalDeltaCents))
        : null,
    knownDeltaCents: sum(knownDeltas.map((r) => r.totalDeltaCents)),
    fullyAttributed,
    knownAttributionComplete,
    shareChangeCents: fullyAttributed ? sum(changes.map((r) => r.shareChangeCents)) : null,
    valuationChangeCents: fullyAttributed ? sum(changes.map((r) => r.valuationChangeCents)) : null,
    residualChangeCents: fullyAttributed ? sum(changes.map((r) => r.residualChangeCents)) : null,
    changes
  };
}

export function portfolioLookThrough(
  input: PortfolioInput,
  versionId: string,
  compositions: unknown,
  dimension: Dimension = 'asset'
) {
  if (!['asset', 'industry'].includes(dimension) || !list(compositions))
    fail('INVALID_PORTFOLIO_COMPOSITION');
  const eligible = new Map<string, Disclosure>();
  for (const c of compositions) {
    if (
      !keys(c, ['fundCode', 'asOf', 'disclosedOn', 'sourceId', 'exposures']) ||
      !text(c.fundCode, /^\d{6}$/) ||
      !isDay(c.asOf) ||
      !isDay(c.disclosedOn) ||
      c.disclosedOn < c.asOf ||
      !text(c.sourceId, /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,199}$/) ||
      !list(c.exposures) ||
      c.exposures.length > 128
    )
      fail('INVALID_PORTFOLIO_COMPOSITION');
    let weight = 0;
    const seen = new Set<string>();
    const exposures: Disclosure['exposures'] = [];
    for (const e of c.exposures) {
      if (
        !keys(e, ['assetId', 'industryId', 'weightBps']) ||
        !text(e.assetId, /^[A-Z0-9][A-Z0-9_.:-]{0,63}$/) ||
        !(e.industryId === null || text(e.industryId, /^[A-Z0-9][A-Z0-9_.:-]{0,63}$/)) ||
        seen.has(e.assetId) ||
        typeof e.weightBps !== 'number' ||
        !Number.isInteger(e.weightBps) ||
        e.weightBps < 1 ||
        e.weightBps > 10000
      )
        fail('INVALID_PORTFOLIO_COMPOSITION');
      weight += e.weightBps;
      seen.add(e.assetId);
      exposures.push({ assetId: e.assetId, industryId: e.industryId, weightBps: e.weightBps });
    }
    if (weight > 10000) fail('INVALID_PORTFOLIO_COMPOSITION');
    if (c.asOf > input.asOf || c.disclosedOn > input.asOf) continue;
    const previous = eligible.get(c.fundCode);
    if (previous && previous.asOf === c.asOf && previous.disclosedOn === c.disclosedOn)
      fail('AMBIGUOUS_PORTFOLIO_COMPOSITION');
    if (
      !previous ||
      c.asOf > previous.asOf ||
      (c.asOf === previous.asOf && c.disclosedOn > previous.disclosedOn)
    )
      eligible.set(c.fundCode, {
        fundCode: c.fundCode,
        asOf: c.asOf,
        disclosedOn: c.disclosedOn,
        sourceId: c.sourceId,
        exposures
      });
  }
  const selected = [...eligible.values()],
    statement = statementForKnownValues(input),
    reconciliation = reconcile(input);
  if (!statement)
    return {
      schemaVersion: 'portfolio-ledger-look-through@1',
      versionId,
      status: 'unavailable' as const,
      reconciliation
    };
  const projected = projectPortfolioLookThrough(
    statement,
    selected.map((c) => {
      const groups = new Map<string, number>();
      for (const e of c.exposures) {
        const id = dimension === 'asset' ? e.assetId : (e.industryId ?? 'UNKNOWN_INDUSTRY');
        groups.set(id, (groups.get(id) ?? 0) + e.weightBps);
      }
      return {
        fundCode: c.fundCode,
        asOf: c.asOf,
        exposures: [...groups].map(([assetId, weightBps]) => ({ assetId, weightBps }))
      };
    })
  );
  const complete =
    reconciliation.missingValues === 0 && input.complete && input.accounts.every((a) => a.complete);
  return {
    ...projected,
    schemaVersion: 'portfolio-ledger-look-through@1',
    versionId,
    status: complete ? ('available' as const) : ('partial' as const),
    basis: 'known-statement-value-only',
    totalPortfolioWeightsAvailable: complete,
    dimension,
    reconciliation,
    navDates: [...new Set(rowEvidence(versionId, input).map((r) => r.navDate))].sort(),
    evidence: selected.map((c) => ({
      fundCode: c.fundCode,
      asOf: c.asOf,
      disclosedOn: c.disclosedOn,
      sourceId: c.sourceId,
      sha256: digest(c)
    }))
  };
}

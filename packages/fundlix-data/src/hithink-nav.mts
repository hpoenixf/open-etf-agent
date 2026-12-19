import { asiaDay, fundDay, fundIdentity, selectFundObservation } from './fund-observation.mts';
import { readItems, type FailureState, type Transport } from './hithink-http.mts';
import { object } from './input.mts';

const navUrl = 'https://fuyao.aicubes.cn/api/fund/performance/nav';
type LatestOptions = Transport & {
  fund: unknown;
  thscode: unknown;
  on: unknown;
  currency: unknown;
};

export async function readHiThinkUnitNav({
  fund,
  thscode,
  on,
  currency,
  apiKey,
  fetchImpl = fetch,
  signal,
  now = () => new Date()
}: LatestOptions) {
  const f = fundIdentity(fund);
  // Full provider identifier has to be checked by the caller, not inferred from the market or share class.
  if (
    f.market !== 'CN-OTC' ||
    typeof thscode !== 'string' ||
    !/^[0-9]{6}\.[A-Z]{2,6}$/.test(thscode) ||
    thscode.slice(0, 6) !== f.code ||
    !fundDay(on) ||
    typeof currency !== 'string' ||
    !/^[A-Z]{3}$/.test(currency)
  )
    throw new Error('FUND_DATA_INVALID_NAV_REQUEST');
  const query = { fund: f, metric: 'unit-nav' as const, on, knownBy: null };
  const unavailable = (status: FailureState) => ({
    schemaVersion: 'fundlix-fund-observation-result@1' as const,
    query,
    status,
    reason: 'provider-state' as const,
    observation: null
  });
  // One bounded GET. This first release candidate never retries, switches billing, uses stale cache,
  // follows a redirect, calls transaction endpoints, or returns raw provider messages/headers/bodies.
  const url = new URL(navUrl);
  url.search = new URLSearchParams({ thscode, range: 'month', nav_type: 'unit' }).toString();
  const result = await readItems(url, { apiKey, fetchImpl, signal });
  if (result.status !== 'ok') return unavailable(result.status);
  if (result.items.length > 40) return unavailable('invalid-response');
  const retrievedAt = now().toISOString();
  const rows = [];
  for (const row of result.items) {
    if (
      !object(row) ||
      typeof row.nav_date !== 'number' ||
      !Number.isSafeInteger(row.nav_date) ||
      row.nav_date < 0 ||
      row.nav_date > 253402271999999
    )
      return unavailable('invalid-response');
    if (row.thscode !== undefined && row.thscode !== thscode)
      return unavailable('invalid-response');
    const value = row.unit_nav;
    if (
      value !== undefined &&
      value !== null &&
      (typeof value !== 'number' ||
        !Number.isFinite(value) ||
        value < 0 ||
        !/^(?:0|[1-9]\d{0,11})(?:\.\d{1,12})?$/.test(String(value)))
    )
      return unavailable('invalid-response');
    rows.push({
      fund: f,
      metric: 'unit-nav',
      basis: 'per-share-unadjusted',
      unit: 'currency-per-share',
      currency,
      value: value === undefined || value === null ? null : String(value),
      observedOn: asiaDay(row.nav_date),
      reportPeriodEnd: null,
      disclosedOn: null,
      retrievedAt,
      status: value === undefined || value === null ? 'missing' : 'available',
      // The endpoint does not provide an independent identity confirmation for its single-fund response.
      source: {
        provider: 'hithink',
        reference:
          'https://github.com/Hithink-Tech-Org/Financial-API/blob/main/docs/api/fund/fund-performance.md#performance-nav',
        identityEvidence: 'request-only'
      }
    });
  }
  try {
    return selectFundObservation(query, rows);
  } catch {
    return unavailable('invalid-response');
  }
}

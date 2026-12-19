import { asiaDay, fundDay, fundIdentity, selectFundObservation } from './fund-observation.mts';
import { object, parseInput } from './input.mts';

const navUrl = 'https://fuyao.aicubes.cn/api/fund/performance/nav';
type FailureState =
  'missing' | 'forbidden' | 'rate-limited' | 'daily-limited' | 'unavailable' | 'invalid-response';
type LatestOptions = {
  fund: unknown;
  thscode: unknown;
  on: unknown;
  currency: unknown;
  apiKey?: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  now?: () => Date;
};

async function boundedBody(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('FUND_DATA_NO_RESPONSE');
  const chunks: Uint8Array[] = [];
  let used = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      used += part.value.byteLength;
      if (used > 131072) throw new Error('FUND_DATA_RESPONSE_TOO_LARGE');
      chunks.push(part.value);
    }
    const all = new Uint8Array(used);
    let index = 0;
    for (const chunk of chunks) {
      all.set(chunk, index);
      index += chunk.byteLength;
    }
    return parseInput(all);
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
function classify(status: number, body: unknown): FailureState | undefined {
  const code = object(body) ? body.code : undefined;
  const message = object(body) ? body.message : undefined;
  if (status === 429 || code === 4001)
    return message === 'daily_limited' ? 'daily-limited' : 'rate-limited';
  if (status === 401 || status === 403 || code === 2001 || code === 2003 || code === 2004)
    return 'forbidden';
  if (status === 404 || code === 3001 || code === 3002) return 'missing';
  if (status >= 500 || code === 5001 || code === 5002 || code === 5003) return 'unavailable';
  if (status !== 200 || code !== 0) return 'invalid-response';
}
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
  if (
    !apiKey ||
    apiKey.trim() !== apiKey ||
    apiKey.length > 512 ||
    !/[!-~]/.test(apiKey) ||
    /[^!-~]/.test(apiKey)
  )
    return unavailable('forbidden');
  // One bounded GET. This first release candidate never retries, switches billing, uses stale cache,
  // follows a redirect, calls transaction endpoints, or returns raw provider messages/headers/bodies.
  const url = new URL(navUrl);
  url.search = new URLSearchParams({ thscode, range: 'month', nav_type: 'unit' }).toString();
  const deadline = AbortSignal.timeout(8000);
  const guard = signal ? AbortSignal.any([signal, deadline]) : deadline;
  if (guard.aborted) return unavailable('unavailable');
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: { 'X-api-key': apiKey, Accept: 'application/json' },
      signal: guard,
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit'
    });
  } catch {
    return unavailable('unavailable');
  }
  let body: unknown;
  try {
    body = await boundedBody(response);
  } catch {
    return unavailable(
      response.status === 200
        ? 'invalid-response'
        : (classify(response.status, null) ?? 'invalid-response')
    );
  }
  const state = classify(response.status, body);
  if (state) return unavailable(state);
  if (
    !object(body) ||
    !object(body.data) ||
    !Array.isArray(body.data.item) ||
    body.data.item.length > 40
  )
    return unavailable('invalid-response');
  const retrievedAt = now().toISOString();
  const rows = [];
  for (const row of body.data.item) {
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

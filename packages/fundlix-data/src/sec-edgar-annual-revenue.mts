import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

// The first slice deliberately has no arbitrary ticker resolver, origin, or query URL.
const issuer = { ticker: 'AAPL', cik: '0000320193' };
const taxonomy = 'us-gaap';
const concept = 'RevenueFromContractWithCustomerExcludingAssessedTax';
const base = 'https://data.sec.gov';
const submissionsUrl = base + '/submissions/CIK' + issuer.cik + '.json';
const companyfactsUrl = base + '/api/xbrl/companyfacts/CIK' + issuer.cik + '.json';
const maxAgeMs = 15 * 60 * 1000;
const yearBounds = [350, 380] as const;
const field = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const asDate = (value: unknown): string | undefined => {
  if (typeof value !== 'string' || value.length !== 10 || !/^\d{4}-\d{2}-\d{2}$/u.test(value))
    return;
  const stamp = Date.parse(value + 'T00:00:00Z');
  if (Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === value) return value;
};
const elapsedDays = (start: string, end: string) =>
  (Date.parse(end) - Date.parse(start)) / 86400000 + 1;
const validAccession = (v: unknown): v is string =>
  typeof v === 'string' && v.length === 20 && /^\d{10}-\d{2}-\d{6}$/u.test(v);
const validDocument = (v: unknown): v is string =>
  typeof v === 'string' && !/\s/u.test(v) && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,110}\.html?$/u.test(v);
type Filing = {
  accession: string;
  form: '10-K' | '10-K/A';
  reportDate: string;
  filed: string;
  url: string;
};
type Options = {
  userAgent: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  pause?: (ms: number) => Promise<unknown>;
};
type Body = { doc: unknown; retrievedAt: string; sha256: string };
type Pair = { submissions: Body; companyfacts: Body; fetchedAt: number };
export class SecEdgarError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}
function need(check: unknown, code: string): asserts check {
  if (!check) throw new SecEdgarError(code);
}
function filingsOf(input: unknown): Filing[] {
  const data = field(input);
  need(
    (data.cik === issuer.cik || data.cik === Number(issuer.cik)) &&
      Array.isArray(data.tickers) &&
      data.tickers.includes(issuer.ticker),
    'SEC_ISSUER_MISMATCH'
  );
  const { form, accessionNumber, filingDate, reportDate, primaryDocument } = field(
    field(data.filings).recent
  );
  need(Array.isArray(form) && form.length <= 3000, 'SEC_INVALID_SUBMISSIONS');
  const columns = [accessionNumber, filingDate, reportDate, primaryDocument];
  need(
    columns.every((column) => Array.isArray(column) && column.length === form.length),
    'SEC_INVALID_SUBMISSIONS'
  );
  const [accessions, dates, periods, documents] = columns as unknown[][];
  return form.flatMap((kind, i): Filing[] => {
    if (kind !== '10-K' && kind !== '10-K/A') return [];
    const filed = asDate(dates[i]);
    const period = asDate(periods[i]);
    const accession = accessions[i];
    const document = documents[i];
    need(
      filed && period && filed >= period && validAccession(accession) && validDocument(document),
      'SEC_INVALID_ANNUAL_FILING'
    );
    return [
      {
        accession,
        form: kind,
        reportDate: period,
        filed,
        url:
          'https://www.sec.gov/Archives/edgar/data/' +
          Number(issuer.cik) +
          '/' +
          accession.replaceAll('-', '') +
          '/' +
          document
      }
    ];
  });
}
function extractRevenue(input: unknown, filing: Filing) {
  const data = field(input);
  need(data.cik === issuer.cik || data.cik === Number(issuer.cik), 'SEC_ISSUER_MISMATCH');
  const fact = field(field(field(data.facts)[taxonomy])[concept]);
  const units = field(fact.units);
  need(Array.isArray(units.USD), 'SEC_REVENUE_USD_MISSING');
  const matches = new Map<string, { start: string; end: string; value: number }>();
  const comparisons: { start: string; value: number }[] = [];
  for (const raw of units.USD) {
    const row = field(raw);
    if (row.end !== filing.reportDate) continue;
    const sameAccession = row.accn === filing.accession;
    // Later annual reports and amendments may repeat the comparative year. Do not silently
    // swap the original filing for a different number in a later report.
    const laterAnnual =
      (row.form === '10-K' || row.form === '10-K/A') &&
      typeof row.filed === 'string' &&
      asDate(row.filed) !== undefined &&
      row.filed > filing.filed;
    if (!sameAccession && !laterAnnual) continue;
    const start = asDate(row.start);
    if (!start) continue;
    const days = elapsedDays(start, filing.reportDate);
    if (days < yearBounds[0] || days > yearBounds[1]) continue;
    need(
      (!sameAccession || row.form === '10-K') &&
        row.fp === 'FY' &&
        Number.isSafeInteger(row.val) &&
        (!sameAccession || row.filed === filing.filed),
      'SEC_AMBIGUOUS_ANNUAL_FACT'
    );
    const value = row.val as number;
    if (!sameAccession) {
      comparisons.push({ start, value });
      continue;
    }
    matches.set(start + ':' + value, { start, end: filing.reportDate, value });
  }
  need(matches.size > 0, 'SEC_ANNUAL_FACT_MISSING');
  need(matches.size === 1, 'SEC_AMBIGUOUS_ANNUAL_FACT');
  const exact = matches.values().next().value!;
  need(
    comparisons.every(({ start, value }) => start !== exact.start || value === exact.value),
    'SEC_COMPARATIVE_REVISION_REVIEW'
  );
  return {
    statement: 'Consolidated statement of operations',
    line: 'Net sales (total revenue)',
    taxonomy,
    concept,
    ...exact,
    durationDays: elapsedDays(exact.start, exact.end),
    currency: 'USD',
    unit: 'USD'
  };
}
function model(query: { issuer: string; periodEnd: string }, data: Pair) {
  const filings = filingsOf(data.submissions.doc);
  const latest = filings
    .filter((item) => item.form === '10-K')
    .sort((a, b) => b.reportDate.localeCompare(a.reportDate) || b.filed.localeCompare(a.filed))[0];
  const exact = filings.filter((item) => item.reportDate === query.periodEnd);
  need(exact.length > 0 && latest, 'SEC_ANNUAL_FILING_MISSING');
  need(!exact.some((item) => item.form === '10-K/A'), 'SEC_AMENDED_FILING_REVIEW');
  need(exact.length === 1, 'SEC_AMBIGUOUS_ANNUAL_FILING');
  return {
    schema: 'fundlix-sec-annual-revenue@1' as const,
    source: 'sec-edgar' as const,
    disclosureOnly: true as const,
    ...issuer,
    metric: extractRevenue(data.companyfacts.doc, exact[0]),
    filing: exact[0],
    latestOriginalAnnualFiling: latest,
    evidence: {
      companyfacts: {
        url: companyfactsUrl,
        retrievedAt: data.companyfacts.retrievedAt,
        sha256: data.companyfacts.sha256
      },
      submissions: {
        url: submissionsUrl,
        retrievedAt: data.submissions.retrievedAt,
        sha256: data.submissions.sha256
      }
    }
  };
}
async function readJson(
  url: string,
  limit: number,
  userAgent: string,
  fetchImpl: typeof fetch,
  now: () => number
): Promise<Body> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: { 'User-Agent': userAgent, Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(12000)
    });
  } catch {
    throw new SecEdgarError('SEC_UNREACHABLE');
  }
  const reject = async (code: string): Promise<never> => {
    await response.body?.cancel().catch(() => undefined);
    throw new SecEdgarError(code);
  };
  if (response.status === 429) return reject('SEC_RATE_LIMITED');
  if (response.status === 403) return reject('SEC_ACCESS_DENIED');
  if (response.status === 404) return reject('SEC_NOT_FOUND');
  if (!response.ok || response.redirected) return reject('SEC_UNEXPECTED_STATUS');
  const mediaType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (mediaType !== 'application/json' || !response.body) return reject('SEC_NOT_JSON');
  const length = response.headers.get('content-length');
  if (length !== null && Number(length) > limit) return reject('SEC_RESPONSE_TOO_LARGE');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => undefined);
        throw new SecEdgarError('SEC_RESPONSE_TOO_LARGE');
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof SecEdgarError) throw error;
    throw new SecEdgarError('SEC_UNREACHABLE');
  } finally {
    reader.releaseLock();
  }
  const bytes = Buffer.concat(chunks, total);
  let doc: unknown;
  try {
    doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new SecEdgarError('SEC_INVALID_JSON');
  }
  return {
    doc,
    retrievedAt: new Date(now()).toISOString(),
    sha256: createHash('sha256').update(bytes).digest('hex')
  };
}
// Explicit user action only. One shared in-flight pair per reader; no stale
// on error fallback and no raw response persisted to disk.
export function createSecEdgarReader({
  userAgent,
  fetchImpl = fetch,
  now = Date.now,
  pause = delay
}: Options) {
  let cache: Pair | undefined;
  let inFlight: Promise<Pair> | undefined;
  let lastRequest: number | undefined;
  const get = async (url: string, limit: number) => {
    if (lastRequest !== undefined) {
      const elapsed = now() - lastRequest;
      if (elapsed < 1000) await pause(1000 - Math.max(0, elapsed));
    }
    lastRequest = now();
    return readJson(url, limit, userAgent, fetchImpl, now);
  };
  return {
    async annualRevenue(query: { issuer: string; periodEnd: string }) {
      need(
        query.issuer === issuer.ticker ||
          query.issuer === issuer.cik ||
          query.issuer === String(Number(issuer.cik)),
        'SEC_UNSUPPORTED_ISSUER'
      );
      need(asDate(query.periodEnd), 'SEC_INVALID_PERIOD_END');
      need(
        typeof userAgent === 'string' &&
          userAgent.length <= 160 &&
          !/[^ -~]/u.test(userAgent) &&
          /^[A-Za-z0-9][ -~]* [^ @]+@[^ @]+\.[^ @]+$/u.test(userAgent),
        'SEC_USER_AGENT_REQUIRED'
      );
      const age = cache === undefined ? Infinity : now() - cache.fetchedAt;
      if (cache === undefined || age < 0 || age >= maxAgeMs) {
        cache = undefined;
        inFlight ??= (async () => {
          const fetchedAt = now();
          const submissions = await get(submissionsUrl, 2 * 1024 * 1024);
          // Fail without downloading the larger endpoint if issuer or annual
          // filings cannot be read from the first response.
          need(filingsOf(submissions.doc).length > 0, 'SEC_ANNUAL_FILING_MISSING');
          const companyfacts = await get(companyfactsUrl, 8 * 1024 * 1024);
          cache = { submissions, companyfacts, fetchedAt };
          return cache;
        })().finally(() => {
          inFlight = undefined;
        });
        cache = await inFlight;
      }
      return model(query, cache);
    }
  };
}

import { asiaDay, fundDay } from './fund-observation.mts';
import { readItems, type Transport, type FailureState } from './hithink-http.mts';
import { object } from './input.mts';

type History = { asset: 'stock' | 'bond'; reportType: string; end: string };
export type HoldingsRequest = Transport & {
  thscode: string;
  history?: History;
  knownBy?: string;
};

function day(ms: unknown) {
  if (typeof ms !== 'number' || !Number.isSafeInteger(ms) || ms <= 0 || ms > 253402271999999)
    return null;
  return asiaDay(ms);
}

export async function readHiThinkHoldings(options: HoldingsRequest) {
  const { thscode, knownBy, apiKey, fetchImpl, signal, now } = options;
  const transport = { apiKey, fetchImpl, signal };
  const history = options.history === undefined ? undefined : { ...options.history };
  if (
    typeof thscode !== 'string' ||
    !/^[0-9]{6}\.[A-Z]{2,6}$/.test(thscode) ||
    (knownBy !== undefined && !fundDay(knownBy)) ||
    (history !== undefined &&
      (!history ||
        !['stock', 'bond'].includes(history.asset) ||
        typeof history.reportType !== 'string' ||
        !/^[a-z_]{1,32}$/.test(history.reportType) ||
        !fundDay(history.end)))
  )
    throw new Error('FUND_DATA_INVALID_HOLDINGS_REQUEST');
  const request = (path: string) => {
    const url = new URL('https://fuyao.aicubes.cn/api/fund/portfolio/' + path);
    url.searchParams.set('thscode', thscode);
    return url;
  };
  const url = request(history ? history.asset + '-history' : 'holdings');
  const source = {
    provider: 'hithink',
    path: url.pathname,
    identityEvidence: 'request-only',
    thscode
  } as const;
  const fail = (status: FailureState | 'not-yet-disclosed', reason?: string) =>
    ({ source, status, reason, holdings: null }) as const;
  if (history) {
    if (knownBy && history.end > knownBy) return fail('not-yet-disclosed', 'period-after-cutoff');
    const dates = await readItems(request(history.asset + '-report-dates'), transport);
    if (dates.status !== 'ok') return fail(dates.status);
    if (
      !dates.items.some(
        (row) =>
          object(row) &&
          row.report_type === history.reportType &&
          day(row.end_date_ms) === history.end
      )
    )
      return fail('missing', 'report-unavailable');
    url.searchParams.set('report_type', history.reportType);
    url.searchParams.set('end_date', history.end);
  }
  const response = await readItems(url, transport);
  if (response.status !== 'ok') return fail(response.status);
  if (!response.items.length) return fail('missing', 'empty-report');
  const retrievedAt = (now?.() ?? new Date()).toISOString();
  const today = asiaDay(Date.parse(retrievedAt));
  const holdings = [];
  const seen = new Set<string>();
  let reportPeriodEnd = history?.end;
  for (const row of response.items) {
    if (!object(row)) return fail('invalid-response');
    const end = day(row.end_date_ms);
    const disclosedOn = day(row.publish_date_ms);
    const modifiedOn = day(row.modify_time_ms);
    const asset = row.asset_type;
    const weight = row.hold_ratio;
    if (
      !end ||
      end > today ||
      (reportPeriodEnd && end !== reportPeriodEnd) ||
      (row.publish_date_ms != null && !disclosedOn) ||
      (row.modify_time_ms != null && (!modifiedOn || modifiedOn < end || modifiedOn > today)) ||
      (disclosedOn && (disclosedOn < end || disclosedOn > today)) ||
      (asset !== 'stock' && asset !== 'bond' && asset !== 'fund') ||
      (history && (asset !== history.asset || row.report_type !== history.reportType)) ||
      typeof row.thscode !== 'string' ||
      !/^[A-Z0-9][A-Z0-9.-]{0,23}\.[A-Z]{2,6}$/.test(row.thscode) ||
      seen.has(row.thscode) ||
      (weight !== null &&
        (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0 || weight > 100))
    )
      return fail('invalid-response');
    reportPeriodEnd = end;
    seen.add(row.thscode);
    if (knownBy && (!disclosedOn || disclosedOn > knownBy))
      return fail(
        'not-yet-disclosed',
        disclosedOn ? 'publication-after-cutoff' : 'publication-unknown'
      );
    if (knownBy && modifiedOn && modifiedOn > knownBy)
      return fail('not-yet-disclosed', 'revision-after-cutoff');
    holdings.push({
      asset,
      security: row.thscode,
      weightPercent: weight,
      disclosedOn,
      modifiedOn,
      denominator: history ? null : 'fund-net-assets'
    } as const);
  }
  return {
    source,
    status: 'available',
    reportPeriodEnd,
    reportType: history?.reportType ?? null,
    retrievedAt,
    coverage: history ? 'reported-subset' : 'top-holdings',
    holdings
  } as const;
}

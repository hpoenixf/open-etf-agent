import { exact } from './input.mts';

export type FundIdentity = Readonly<{
  market: 'CN-OTC' | 'SSE' | 'SZSE' | 'HKEX';
  code: string;
  shareClass: string | null;
}>;
export type FundMetric =
  'unit-nav' | 'cumulative-nav' | 'adjusted-nav' | 'close' | 'holding-weight';
type ObservationStatus = 'available' | 'missing' | 'stale' | 'forbidden' | 'not-yet-disclosed';
const basis = {
  'unit-nav': 'per-share-unadjusted',
  'cumulative-nav': 'cumulative',
  'adjusted-nav': 'adjusted',
  close: 'close-unadjusted',
  'holding-weight': 'fund-net-assets'
} as const;
const key = {
  identity: ['market', 'code', 'shareClass'],
  query: ['fund', 'metric', 'on', 'knownBy'],
  row: [
    'fund',
    'metric',
    'basis',
    'currency',
    'unit',
    'value',
    'observedOn',
    'reportPeriodEnd',
    'disclosedOn',
    'retrievedAt',
    'status',
    'source'
  ],
  source: ['provider', 'reference', 'identityEvidence']
};
const dateRE = /^\d{4}-\d{2}-\d{2}$/;
const moneyRE = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,12})?$/;
const bad = () => {
  throw new Error('FUND_DATA_INVALID_CONTRACT');
};
export function fundDay(value: unknown): value is string {
  if (typeof value !== 'string' || !dateRE.test(value) || value.startsWith('0000')) return false;
  const d = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value;
}
export function asiaDay(timestamp: number) {
  const format = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });
  const fields = Object.fromEntries(
    format.formatToParts(timestamp).map(({ type, value }) => [type, value])
  );
  return fields.year.padStart(4, '0') + '-' + fields.month + '-' + fields.day;
}
function utc(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value))
    return false;
  const d = new Date(value);
  return Number.isFinite(d.getTime()) && d.toISOString() === value;
}
function metric(value: unknown): value is FundMetric {
  return typeof value === 'string' && Object.hasOwn(basis, value);
}
function text(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    value.trim() === value &&
    value.length > 0 &&
    value.length <= max &&
    !/[\u0000-\u001f\u007f]/.test(value)
  );
}
export function fundIdentity(raw: unknown): FundIdentity {
  const f = exact(raw, key.identity);
  if (
    (f.market !== 'CN-OTC' && f.market !== 'SSE' && f.market !== 'SZSE' && f.market !== 'HKEX') ||
    typeof f.code !== 'string' ||
    !/^[0-9]{5,6}$/.test(f.code) ||
    (f.market === 'HKEX' ? f.code.length !== 5 : f.code.length !== 6) ||
    (f.shareClass !== null &&
      (typeof f.shareClass !== 'string' || !/^[A-Z0-9-]{1,12}$/.test(f.shareClass))) ||
    (f.market === 'CN-OTC' && f.shareClass === null)
  )
    return bad();
  return { market: f.market, code: f.code, shareClass: f.shareClass };
}
function source(raw: unknown) {
  const s = exact(raw, key.source);
  if (
    (s.identityEvidence !== 'request-only' &&
      s.identityEvidence !== 'verified-response' &&
      s.identityEvidence !== 'synthetic') ||
    !text(s.provider, 32) ||
    !/^[a-z0-9-]+$/.test(s.provider) ||
    !text(s.reference, 250)
  )
    return bad();
  return { provider: s.provider, reference: s.reference, identityEvidence: s.identityEvidence };
}
export function fundObservation(raw: unknown) {
  const x = exact(raw, key.row);
  const fund = fundIdentity(x.fund),
    origin = source(x.source),
    m = x.metric,
    status = x.status;
  if (
    !metric(m) ||
    x.basis !== basis[m] ||
    !fundDay(x.observedOn) ||
    !utc(x.retrievedAt) ||
    x.observedOn > asiaDay(Date.parse(x.retrievedAt)) ||
    (x.disclosedOn !== null &&
      (!fundDay(x.disclosedOn) ||
        x.disclosedOn < x.observedOn ||
        x.disclosedOn > asiaDay(Date.parse(x.retrievedAt)))) ||
    (status !== 'available' &&
      status !== 'stale' &&
      status !== 'missing' &&
      status !== 'forbidden') ||
    (status === 'available'
      ? typeof x.value !== 'string' || !moneyRE.test(x.value)
      : x.value !== null)
  )
    return bad();
  if (m === 'holding-weight') {
    if (
      x.unit !== 'percent' ||
      x.currency !== null ||
      !fundDay(x.reportPeriodEnd) ||
      x.reportPeriodEnd !== x.observedOn ||
      (typeof x.value === 'string' && Number(x.value) > 100)
    )
      return bad();
  } else if (
    x.unit !== 'currency-per-share' ||
    typeof x.currency !== 'string' ||
    !/^[A-Z]{3}$/.test(x.currency) ||
    x.reportPeriodEnd !== null ||
    (m === 'close' && fund.market === 'CN-OTC')
  )
    return bad();
  return {
    fund,
    metric: m,
    basis: basis[m],
    currency: x.currency as string | null,
    unit: x.unit,
    value: x.value as string | null,
    observedOn: x.observedOn,
    reportPeriodEnd: x.reportPeriodEnd as string | null,
    disclosedOn: x.disclosedOn,
    retrievedAt: x.retrievedAt,
    status,
    source: origin
  } as const;
}
function sameIdentity(a: FundIdentity, b: FundIdentity) {
  return a.market === b.market && a.code === b.code && a.shareClass === b.shareClass;
}
export function fundQuery(raw: unknown) {
  const x = exact(raw, key.query);
  const fund = fundIdentity(x.fund);
  if (
    !metric(x.metric) ||
    !fundDay(x.on) ||
    (x.knownBy !== null && (!fundDay(x.knownBy) || x.knownBy < x.on))
  )
    return bad();
  return { fund, metric: x.metric, on: x.on, knownBy: x.knownBy };
}
export function selectFundObservation(query: unknown, rows: unknown) {
  const q = fundQuery(query);
  if (!Array.isArray(rows) || rows.length > 256) return bad();
  const matches = rows
    .map(fundObservation)
    .filter((x) => sameIdentity(x.fund, q.fund) && x.metric === q.metric && x.observedOn === q.on);
  if (matches.length > 1) throw new Error('FUND_DATA_AMBIGUOUS_OBSERVATION');
  const row = matches[0];
  let status: ObservationStatus = row?.status ?? 'missing';
  let reason:
    | 'no-exact-observation'
    | 'provider-state'
    | 'publication-after-cutoff'
    | 'publication-unknown'
    | null = row?.status === 'available' ? null : row ? 'provider-state' : 'no-exact-observation';
  if (
    row &&
    status === 'available' &&
    q.knownBy !== null &&
    (row.disclosedOn === null || row.disclosedOn > q.knownBy)
  ) {
    status = 'not-yet-disclosed';
    reason = row.disclosedOn === null ? 'publication-unknown' : 'publication-after-cutoff';
  }
  return {
    schemaVersion: 'fundlix-fund-observation-result@1',
    query: q,
    status,
    reason,
    observation: row ? { ...row, value: status === 'available' ? row.value : null, status } : null
  };
}

export type FundQuery = ReturnType<typeof fundQuery>;
export type FundObservation = ReturnType<typeof fundObservation>;
export type FundObservationResult = ReturnType<typeof selectFundObservation>;

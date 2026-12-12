type FeeBasis = 'annual-expense-ratio' | 'annual-management-fee';
type ReturnBasis = 'nav-price' | 'total-return-index';
type Coverage = 'complete' | 'partial';
type WeightKey = 'holdings' | 'sectors';
type Side = 'left' | 'right';
type Window = { start: string; end: string };
type Weight = { id: string; bps: number };
type Weights = { classification: string; coverage: Coverage; weights: Weight[] };
type Series = {
  basis: ReturnBasis;
  values: Array<{ date: string; value?: number | null }>;
};
type Snapshot = {
  fundId: string;
  shareClassId: string;
  currency: string;
  asOf: string;
  feeBps: number | null;
  feeBasis: FeeBasis | null;
  holdings: Weights | null;
  sectors: Weights | null;
  series: Series | null;
};

type Missing = { status: 'missing'; value: null; missing: string[] };
type IncomparableReason =
  | 'currency-mismatch'
  | 'snapshot-date-mismatch'
  | 'fee-basis-mismatch'
  | 'classification-mismatch'
  | 'return-basis-mismatch'
  | 'numeric-range';
type Incomparable = {
  status: 'incomparable';
  value: null;
  missing: [];
  reason: IncomparableReason;
};
type FeeOk = {
  status: 'ok';
  value: number;
  unit: 'bps';
  basis: FeeBasis;
  formula: string;
  inputs: Record<Side, number>;
  missing: [];
};
type WeightOk = {
  status: 'ok';
  value: number;
  unit: 'bps';
  basis: string;
  formula: string;
  inputs: Array<{ id: string; left: number; right: number }>;
  missing: [];
};
type ReturnOk = {
  status: 'ok';
  left: number;
  right: number;
  difference: number;
  unit: 'decimal-return';
  basis: ReturnBasis;
  formula: string;
  inputs: Record<Side, { start: number; end: number }>;
  missing: [];
};

const fail = (code: string): never => {
  throw new Error(code);
};
const record = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const list = (v: unknown): v is unknown[] => Array.isArray(v);
const identifier = (v: unknown): v is string =>
  typeof v === 'string' &&
  v === v.trim() &&
  v.length > 0 &&
  v.length <= 128 &&
  !/[\u0000-\u001f]/.test(v);
const date = (v: unknown): v is string =>
  typeof v === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(v) &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString().slice(0, 10) === v;
const basisPoints = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 10000;
const feeKind = (v: unknown): v is FeeBasis =>
  v === 'annual-expense-ratio' || v === 'annual-management-fee';
const returnKind = (v: unknown): v is ReturnBasis =>
  v === 'nav-price' || v === 'total-return-index';
const round = (v: number) => Number(v.toFixed(12));
const missing = (...fields: string[]): Missing => ({
  status: 'missing',
  value: null,
  missing: fields
});
const incomparable = (reason: IncomparableReason): Incomparable => ({
  status: 'incomparable',
  value: null,
  missing: [],
  reason
});

function assertWeights(value: unknown): asserts value is Weights {
  if (
    !record(value) ||
    !identifier(value.classification) ||
    (value.coverage !== 'complete' && value.coverage !== 'partial') ||
    !list(value.weights) ||
    value.weights.length > 10000
  )
    return fail('INVALID_WEIGHTS');
  let sum = 0;
  const ids = new Set<string>();
  for (const row of value.weights) {
    if (!record(row) || !identifier(row.id) || !basisPoints(row.bps) || ids.has(row.id))
      return fail('INVALID_WEIGHT_ROW');
    ids.add(row.id);
    sum += row.bps;
  }
  if (sum > 10000 || (value.coverage === 'complete' && sum !== 10000)) fail('INVALID_WEIGHT_TOTAL');
}

function validateWeights(value: unknown): Weights | null {
  if (value == null) return null;
  assertWeights(value);
  return value;
}

function assertSeries(
  value: unknown,
  shareClassId: string,
  currency: string,
  asOf: string
): asserts value is Series {
  if (!record(value) || value.shareClassId !== shareClassId || value.currency !== currency)
    return fail('INVALID_SERIES_IDENTITY');
  if (!returnKind(value.basis) || !list(value.values) || value.values.length > 20000)
    return fail('INVALID_SERIES');
  const seen = new Set<string>();
  for (const row of value.values) {
    if (
      !record(row) ||
      !date(row.date) ||
      row.date > asOf ||
      seen.has(row.date) ||
      (row.value != null &&
        (typeof row.value !== 'number' || !Number.isFinite(row.value) || row.value <= 0))
    )
      return fail('INVALID_SERIES_OBSERVATION');
    seen.add(row.date);
  }
}

function validateSnapshot(snapshot: unknown): Snapshot {
  if (
    !record(snapshot) ||
    snapshot.schemaVersion !== 'etf-snapshot@1' ||
    !identifier(snapshot.fundId) ||
    !identifier(snapshot.shareClassId) ||
    typeof snapshot.currency !== 'string' ||
    !/^[A-Z]{3}$/.test(snapshot.currency)
  )
    return fail('INVALID_SNAPSHOT_IDENTITY');
  if (!date(snapshot.asOf)) return fail('INVALID_AS_OF');
  const { feeBps = null, feeBasis = null, series = null } = snapshot;
  if ((feeBps !== null && !basisPoints(feeBps)) || (feeBasis !== null && !feeKind(feeBasis)))
    return fail('INVALID_FEE');
  if (series !== null)
    assertSeries(series, snapshot.shareClassId, snapshot.currency, snapshot.asOf);
  return {
    fundId: snapshot.fundId,
    shareClassId: snapshot.shareClassId,
    currency: snapshot.currency,
    asOf: snapshot.asOf,
    feeBps,
    feeBasis,
    holdings: validateWeights(snapshot.holdings),
    sectors: validateWeights(snapshot.sectors),
    series
  };
}

function sides<T>(left: T, right: T): Array<[Side, T]> {
  return [
    ['left', left],
    ['right', right]
  ];
}

function feeComparison(left: Snapshot, right: Snapshot): FeeOk | Missing | Incomparable {
  const absent: string[] = [];
  for (const [side, input] of sides(left, right)) {
    if (input.feeBps === null) absent.push(side + '.feeBps');
    if (input.feeBasis === null) absent.push(side + '.feeBasis');
  }
  if (
    left.feeBps === null ||
    right.feeBps === null ||
    left.feeBasis === null ||
    right.feeBasis === null
  )
    return missing(...absent);
  if (left.feeBasis !== right.feeBasis) return incomparable('fee-basis-mismatch');
  return {
    status: 'ok',
    value: left.feeBps - right.feeBps,
    unit: 'bps',
    basis: left.feeBasis,
    formula: 'left annual fee bps - right annual fee bps',
    inputs: { left: left.feeBps, right: right.feeBps },
    missing: []
  };
}

function weightComparison(
  left: Weights | null,
  right: Weights | null,
  key: WeightKey
): WeightOk | Missing | Incomparable {
  const absent: string[] = [];
  for (const [side, input] of sides(left, right)) {
    if (!input) absent.push(side + '.' + key);
    else if (input.coverage !== 'complete') absent.push(side + '.' + key + '.completeCoverage');
  }
  if (left?.coverage !== 'complete' || right?.coverage !== 'complete') return missing(...absent);
  if (left.classification !== right.classification) return incomparable('classification-mismatch');
  const rightWeights = new Map(right.weights.map((row) => [row.id, row.bps]));
  const inputs: WeightOk['inputs'] = [];
  for (const row of left.weights) {
    const bps = rightWeights.get(row.id);
    if (bps !== undefined) inputs.push({ id: row.id, left: row.bps, right: bps });
  }
  return {
    status: 'ok',
    value: inputs.reduce((sum, row) => sum + Math.min(row.left, row.right), 0),
    unit: 'bps',
    basis: left.classification,
    formula: 'sum(min(left weight bps, right weight bps)) over matched identifiers',
    inputs,
    missing: []
  };
}

function endpoints(series: Series | null, window: Window, side: Side, absent: string[]) {
  if (!series) {
    absent.push(side + '.series');
    return null;
  }
  const observations = new Map(series.values.map((row) => [row.date, row.value]));
  const start = observations.get(window.start) ?? null;
  const end = observations.get(window.end) ?? null;
  if (start === null) absent.push(side + '.series.start');
  if (end === null) absent.push(side + '.series.end');
  return start === null || end === null ? null : { start, end };
}

function returnComparison(
  left: Series | null,
  right: Series | null,
  window: Window
): ReturnOk | Missing | Incomparable {
  const absent: string[] = [];
  const leftEndpoints = endpoints(left, window, 'left', absent);
  const rightEndpoints = endpoints(right, window, 'right', absent);
  if (!left || !right || !leftEndpoints || !rightEndpoints) return missing(...absent);
  if (left.basis !== right.basis) return incomparable('return-basis-mismatch');
  const inputs = { left: leftEndpoints, right: rightEndpoints };
  const lhs = inputs.left.end / inputs.left.start - 1,
    rhs = inputs.right.end / inputs.right.start - 1;
  if (![lhs, rhs, lhs - rhs].every(Number.isFinite)) return incomparable('numeric-range');
  return {
    status: 'ok',
    left: round(lhs),
    right: round(rhs),
    difference: round(lhs - rhs),
    unit: 'decimal-return',
    basis: left.basis,
    formula: 'end / start - 1 for each share class; difference = left return - right return',
    inputs,
    missing: []
  };
}

export function compareEtfSnapshots(
  leftInput: unknown,
  rightInput: unknown,
  { start, end }: { start: unknown; end: unknown }
) {
  const left = validateSnapshot(leftInput);
  const right = validateSnapshot(rightInput);
  if (!date(start) || !date(end) || start >= end) return fail('INVALID_RETURN_WINDOW');
  const mismatch: IncomparableReason | null =
    left.currency !== right.currency
      ? 'currency-mismatch'
      : left.asOf !== right.asOf
        ? 'snapshot-date-mismatch'
        : null;
  const snapshots = [left, right].map(
    ({ fundId, shareClassId, currency, asOf, feeBasis, holdings, sectors, series }) => ({
      fundId,
      shareClassId,
      currency,
      asOf,
      feeBasis,
      holdingsClassification: holdings?.classification ?? null,
      sectorsClassification: sectors?.classification ?? null,
      returnBasis: series?.basis ?? null
    })
  );
  const window = { start, end };
  return {
    schemaVersion: 'etf-comparison@1' as const,
    snapshots,
    window,
    fees: mismatch ? incomparable(mismatch) : feeComparison(left, right),
    holdings: mismatch
      ? incomparable(mismatch)
      : weightComparison(left.holdings, right.holdings, 'holdings'),
    sectors: mismatch
      ? incomparable(mismatch)
      : weightComparison(left.sectors, right.sectors, 'sectors'),
    returns: mismatch ? incomparable(mismatch) : returnComparison(left.series, right.series, window)
  };
}

// Fixed three-column CSV, with quoted cells and conventional escaped quotes.
function csvRows(text: string): Array<[string, string, string]> {
  const rows: string[][] = [];
  let row: string[] = [],
    field = '',
    quoted = false,
    closed = false;
  function pushField() {
    row.push(field);
    field = '';
    closed = false;
  }
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index++;
        } else {
          quoted = false;
          closed = true;
        }
      } else field += char;
    } else if (char === ',') pushField();
    else if (char === '\r' || char === '\n') {
      if (char === '\r' && text[++index] !== '\n') fail('INVALID_CSV_NEWLINE');
      pushField();
      rows.push(row);
      row = [];
    } else if (closed) fail('INVALID_CSV_QUOTE');
    else if (char === '"') {
      if (field) fail('INVALID_CSV_QUOTE');
      quoted = true;
    } else field += char;
  }
  if (quoted) fail('INVALID_CSV_QUOTE');
  if (row.length || closed || field) {
    pushField();
    rows.push(row);
  }
  if (rows.shift()?.join(',') !== 'kind,key,value' || rows.some((item) => item.length !== 3))
    fail('INVALID_CSV_COLUMNS');
  return rows.map(([kind, key, value]) => [kind, key, value]);
}

const csvNumber = (value: string): number | null => {
  if (value === '') return null;
  if (!/^\d+(?:\.\d+)?$/.test(value)) fail('INVALID_CSV_NUMBER');
  return Number(value);
};
const metadataKeys = new Set([
  'fundId',
  'shareClassId',
  'currency',
  'asOf',
  'feeBasis',
  'feeBps',
  'holdingsClassification',
  'holdingsCoverage',
  'sectorsClassification',
  'sectorsCoverage',
  'seriesShareClassId',
  'seriesCurrency',
  'seriesBasis'
]);

// A parsed record is still untrusted until comparison validates both snapshots.
export function parseEtfSnapshot(text: string, format: string): unknown {
  if (format === 'json') return JSON.parse(text);
  if (format !== 'csv') fail('INVALID_SNAPSHOT_FORMAT');
  type CsvWeight = { id: string; bps: number | null };
  const meta = new Map<string, string>(),
    holdings: CsvWeight[] = [],
    sectors: CsvWeight[] = [],
    values: Array<{ date: string; value: number | null }> = [];
  for (const [kind, key, value] of csvRows(text)) {
    switch (kind) {
      case 'meta':
        if (!metadataKeys.has(key) || meta.has(key)) fail('INVALID_CSV_METADATA');
        meta.set(key, value);
        break;
      case 'holding':
        holdings.push({ id: key, bps: csvNumber(value) });
        break;
      case 'sector':
        sectors.push({ id: key, bps: csvNumber(value) });
        break;
      case 'observation':
        values.push({ date: key, value: csvNumber(value) });
        break;
      default:
        fail('INVALID_CSV_KIND');
    }
  }
  const group = (name: WeightKey, weights: CsvWeight[]) =>
    weights.length || meta.has(name + 'Classification') || meta.has(name + 'Coverage')
      ? {
          classification: meta.get(name + 'Classification'),
          coverage: meta.get(name + 'Coverage'),
          weights
        }
      : null;
  const series =
    values.length ||
    ['seriesShareClassId', 'seriesCurrency', 'seriesBasis'].some((key) => meta.has(key))
      ? {
          shareClassId: meta.get('seriesShareClassId'),
          currency: meta.get('seriesCurrency'),
          basis: meta.get('seriesBasis'),
          values
        }
      : null;
  return {
    schemaVersion: 'etf-snapshot@1',
    fundId: meta.get('fundId'),
    shareClassId: meta.get('shareClassId'),
    currency: meta.get('currency'),
    asOf: meta.get('asOf'),
    feeBasis: meta.get('feeBasis') || null,
    feeBps: csvNumber(meta.get('feeBps') ?? ''),
    holdings: group('holdings', holdings),
    sectors: group('sectors', sectors),
    series
  };
}

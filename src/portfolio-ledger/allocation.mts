/** Small read-only projection. The host supplies authorize and readSnapshot;
 * neither the request body nor a model can choose a principal or a source. */
const unavailable = () => ({ status: 'unavailable' as const });
const record = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const list = (v: unknown): v is unknown[] => Array.isArray(v);
type AllocationStatus = 'stale' | 'estimated' | 'available' | 'partial';
interface Bucket {
  id: string;
  actualBps: number;
  targetBps?: number;
  deltaBps?: number;
}
export interface AllocationReaderOptions<Context> {
  authorize: (context: Context) => unknown;
  readSnapshot: () => unknown;
  now?: () => number;
  maxAgeDays?: number;
}
const isDay = (s: unknown): s is string =>
  typeof s === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s;
const bps = (x: unknown): x is number =>
  typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= 10000;
const bucketId = (s: unknown): s is string =>
  typeof s === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(s);
const dayMs = 86400000;

const instantString = (s: unknown): s is string =>
  typeof s === 'string' &&
  /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:[0-5]\d)$/.test(
    s
  ) &&
  isDay(s.slice(0, 10)) &&
  Number.isFinite(Date.parse(s));

// A recent retrieval is not evidence of a recent holding or valuation.
function readSourceDates(input: Record<string, unknown>, asOf: string) {
  const d = input.sourceDates;
  if (d === undefined) return undefined;
  if (
    !record(d) ||
    d.holdingsAsOf !== asOf ||
    (d.valuationAsOf !== null && !isDay(d.valuationAsOf)) ||
    !instantString(d.reportGeneratedAt) ||
    !instantString(d.retrievedAt) ||
    Date.parse(d.retrievedAt) < Date.parse(d.reportGeneratedAt) ||
    (d.freshness !== 'fresh' && d.freshness !== 'estimated' && d.freshness !== 'stale')
  )
    return null;
  return {
    holdingsAsOf: d.holdingsAsOf,
    valuationAsOf: d.valuationAsOf,
    reportGeneratedAt: d.reportGeneratedAt,
    retrievedAt: d.retrievedAt,
    freshness: d.freshness
  };
}

export function createOwnerAllocationReader<Context = unknown>({
  authorize,
  readSnapshot,
  now = Date.now,
  maxAgeDays = 7
}: AllocationReaderOptions<Context>) {
  if (
    typeof authorize !== 'function' ||
    typeof readSnapshot !== 'function' ||
    typeof now !== 'function' ||
    !Number.isInteger(maxAgeDays) ||
    maxAgeDays < 0 ||
    maxAgeDays > 31
  ) {
    throw new TypeError('Invalid owner-allocation dependencies');
  }
  return async function readOwnerAllocation(requestContext: Context) {
    // Avoid even touching the source on unauthorized or unknown identities.
    if ((await authorize(requestContext)) !== 'owner') return { status: 'denied' as const };
    let input: unknown;
    try {
      input = await readSnapshot();
    } catch {
      return unavailable();
    }
    if (
      !record(input) ||
      input.schemaVersion !== 'portfolio-allocation-snapshot@1' ||
      !isDay(input.asOf) ||
      !list(input.buckets) ||
      input.buckets.length < 1 ||
      input.buckets.length > 32 ||
      typeof input.complete !== 'boolean'
    )
      return unavailable();
    const sourceDates = readSourceDates(input, input.asOf);
    if (sourceDates === null) return unavailable();
    const ids = new Set<string>();
    let actualTotal = 0,
      targetTotal = 0,
      targetCount = 0;
    const buckets: Bucket[] = [];
    for (const row of input.buckets) {
      if (
        !record(row) ||
        !bucketId(row.id) ||
        ids.has(row.id) ||
        !bps(row.actualBps) ||
        (row.targetBps !== null && row.targetBps !== undefined && !bps(row.targetBps))
      )
        return unavailable();
      ids.add(row.id);
      actualTotal += row.actualBps;
      if (row.targetBps != null) {
        targetTotal += row.targetBps;
        targetCount++;
      }
      buckets.push({
        id: row.id,
        actualBps: row.actualBps,
        ...(row.targetBps == null ? {} : { targetBps: row.targetBps })
      });
    }
    if (actualTotal > 10000 || targetTotal > 10000 || (input.complete && actualTotal !== 10000))
      return unavailable();
    const instant = now(),
      date = Date.parse(input.asOf);
    if (!Number.isFinite(instant) || date > instant) return unavailable();
    if (sourceDates?.valuationAsOf && Date.parse(sourceDates.valuationAsOf) > instant)
      return unavailable();
    const stale =
      Math.floor((instant - date) / dayMs) > maxAgeDays || sourceDates?.freshness === 'stale';
    const estimated = sourceDates?.freshness === 'estimated' || sourceDates?.valuationAsOf === null;
    const comparable =
      !stale &&
      !estimated &&
      input.complete &&
      targetCount === buckets.length &&
      targetTotal === 10000;
    const status: AllocationStatus = stale
      ? 'stale'
      : estimated
        ? 'estimated'
        : input.complete
          ? 'available'
          : 'partial';
    return {
      status,
      asOf: input.asOf,
      unit: 'bps' as const,
      ...(sourceDates ? { sourceDates } : {}),
      buckets: buckets.map((row) =>
        comparable && row.targetBps !== undefined
          ? { ...row, deltaBps: row.actualBps - row.targetBps }
          : row
      )
    };
  };
}

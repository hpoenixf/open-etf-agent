/** Small read-only projection. The host supplies authorize and readSnapshot;
 * neither the request body nor a model can choose a principal or a source. */
const unavailable = () => ({ status: 'unavailable' });
const isDay = (s) =>
  typeof s === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s;
const bps = (x) => Number.isInteger(x) && x >= 0 && x <= 10000;
const bucketId = (s) => typeof s === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(s);
const dayMs = 86400000;

const instantString = (s) =>
  typeof s === 'string' &&
  /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:[0-5]\d)$/.test(
    s
  ) &&
  isDay(s.slice(0, 10)) &&
  Number.isFinite(Date.parse(s));

// A recent retrieval is not evidence of a recent holding or valuation.
function readSourceDates(input) {
  const d = input.sourceDates;
  if (d === undefined) return undefined;
  if (
    !d ||
    d.holdingsAsOf !== input.asOf ||
    (d.valuationAsOf !== null && !isDay(d.valuationAsOf)) ||
    !instantString(d.reportGeneratedAt) ||
    !instantString(d.retrievedAt) ||
    Date.parse(d.retrievedAt) < Date.parse(d.reportGeneratedAt) ||
    !['fresh', 'estimated', 'stale'].includes(d.freshness)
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

export function createOwnerAllocationReader({
  authorize,
  readSnapshot,
  now = Date.now,
  maxAgeDays = 7
}) {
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
  return async function readOwnerAllocation(requestContext) {
    // Avoid even touching the source on unauthorized or unknown identities.
    if ((await authorize(requestContext)) !== 'owner') return { status: 'denied' };
    let input;
    try {
      input = await readSnapshot();
    } catch {
      return unavailable();
    }
    if (
      input?.schemaVersion !== 'portfolio-allocation-snapshot@1' ||
      !isDay(input.asOf) ||
      !Array.isArray(input.buckets) ||
      input.buckets.length < 1 ||
      input.buckets.length > 32 ||
      typeof input.complete !== 'boolean'
    )
      return unavailable();
    const sourceDates = readSourceDates(input);
    if (sourceDates === null) return unavailable();
    const ids = new Set();
    let actualTotal = 0,
      targetTotal = 0,
      targetCount = 0;
    const buckets = [];
    for (const row of input.buckets) {
      if (
        !bucketId(row?.id) ||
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
    return {
      status: stale ? 'stale' : estimated ? 'estimated' : input.complete ? 'available' : 'partial',
      asOf: input.asOf,
      unit: 'bps',
      ...(sourceDates ? { sourceDates } : {}),
      buckets: buckets.map((row) =>
        comparable ? { ...row, deltaBps: row.actualBps - row.targetBps } : row
      )
    };
  };
}

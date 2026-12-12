import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { createOwnerAllocationReader } from './allocation.mts';
import type { AllocationReaderOptions } from './allocation.mts';
type StatementOptions<Context> = Omit<AllocationReaderOptions<Context>, 'readSnapshot'> & {
  snapshotFile: string;
};

const MAX_BYTES = 128 * 1024;
const day = (s: unknown): s is string =>
  typeof s === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s;
const bucket = (s: unknown): s is string =>
  typeof s === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(s);
const KEY_ORDER = Object.freeze([
  'asOf',
  'currency',
  'declaredTotalCents',
  'holdings',
  'schemaVersion'
]);
const ROW_KEYS = Object.freeze(['bucket', 'fundCode', 'navDate', 'valueCents']);
const hasKeys = (x: unknown, keys: readonly string[]): x is Record<string, unknown> =>
  x !== null &&
  typeof x === 'object' &&
  !Array.isArray(x) &&
  Object.keys(x).sort().join(',') === keys.join(',');
const list = (v: unknown): v is unknown[] => Array.isArray(v);
const cents = (x: unknown): x is number =>
  typeof x === 'number' && Number.isSafeInteger(x) && x > 0 && x <= 100_000_000_000;

export function projectFundStatement(input: unknown) {
  if (
    !hasKeys(input, KEY_ORDER) ||
    input.schemaVersion !== 'fund-valuation-statement@1' ||
    input.currency !== 'CNY' ||
    !day(input.asOf) ||
    !cents(input.declaredTotalCents) ||
    !list(input.holdings) ||
    input.holdings.length < 1 ||
    input.holdings.length > 512
  )
    throw new Error('INVALID_STATEMENT');
  const totals = new Map<string, number>(),
    codes = new Set<string>(),
    navDays = new Set<string>();
  let sum = 0;
  for (const row of input.holdings) {
    if (
      !hasKeys(row, ROW_KEYS) ||
      typeof row.fundCode !== 'string' ||
      !/^\d{6}$/.test(row.fundCode) ||
      codes.has(row.fundCode) ||
      !bucket(row.bucket) ||
      !day(row.navDate) ||
      row.navDate > input.asOf ||
      !cents(row.valueCents)
    )
      throw new Error('INVALID_STATEMENT_ROW');
    codes.add(row.fundCode);
    navDays.add(row.navDate);
    sum += row.valueCents;
    totals.set(row.bucket, (totals.get(row.bucket) ?? 0) + row.valueCents);
  }
  if (sum !== input.declaredTotalCents || totals.size > 32)
    throw new Error('STATEMENT_TOTAL_MISMATCH');
  const items = [...totals]
    .map(([id, value]) => {
      const numerator = BigInt(value) * 10000n,
        denominator = BigInt(sum);
      return { id, actualBps: Number(numerator / denominator), remainder: numerator % denominator };
    })
    .sort((a, b) =>
      a.remainder === b.remainder ? (a.id < b.id ? -1 : 1) : a.remainder > b.remainder ? -1 : 1
    );
  const left = 10000 - items.reduce((a, b) => a + b.actualBps, 0);
  for (let i = 0; i < left; i++) items[i].actualBps++;
  const days = [...navDays].sort();
  return {
    allocation: {
      schemaVersion: 'portfolio-allocation-snapshot@1' as const,
      asOf: input.asOf,
      complete: true,
      buckets: items
        .sort((a, b) => (a.id < b.id ? -1 : 1))
        .map(({ id, actualBps }) => ({ id, actualBps }))
    },
    valuation: {
      basis: 'fund-statement-only' as const,
      currency: 'CNY' as const,
      earliestNavDate: days[0],
      latestNavDate: days[days.length - 1],
      mixedNavDates: days.length > 1
    }
  };
}

export async function readPrivatePortfolioJson(file: string): Promise<unknown> {
  if (typeof process.getuid !== 'function' || !constants.O_NOFOLLOW)
    throw new Error('UNSUPPORTED_PRIVATE_FILE');
  const h = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = await h.stat();
    if (
      !st.isFile() ||
      st.uid !== process.getuid() ||
      (st.mode & 0o077) !== 0 ||
      st.size < 1 ||
      st.size > MAX_BYTES
    )
      throw new Error('UNSAFE_PRIVATE_FILE');
    const b = Buffer.alloc(MAX_BYTES + 1);
    let n = 0;
    while (n < b.length) {
      const r = await h.read(b, n, b.length - n, null);
      if (!r.bytesRead) break;
      n += r.bytesRead;
    }
    if (n > MAX_BYTES) throw new Error('UNSAFE_PRIVATE_FILE');
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(b.subarray(0, n)));
  } finally {
    await h.close();
  }
}

// Instantiate from trusted host settings, never from a URL, request body or model arguments.
export function createOwnerPortfolioTool<Context = unknown>({
  authorize,
  snapshotFile,
  now = Date.now,
  maxAgeDays = 7
}: StatementOptions<Context>) {
  if (
    typeof authorize !== 'function' ||
    typeof snapshotFile !== 'string' ||
    !isAbsolute(snapshotFile)
  )
    throw new TypeError('Trusted owner and private file are required');
  return async function getPortfolioOverview(context: Context) {
    // No file metadata or contents are accessed before trusted authorization.
    try {
      if ((await authorize(context)) !== 'owner') return { status: 'denied' as const };
    } catch {
      return { status: 'denied' as const };
    }
    let projected: ReturnType<typeof projectFundStatement> | undefined;
    const read = createOwnerAllocationReader({
      authorize: () => 'owner',
      now,
      maxAgeDays,
      readSnapshot: async () => {
        projected = projectFundStatement(await readPrivatePortfolioJson(snapshotFile));
        return projected.allocation;
      }
    });
    const result = await read(undefined);
    return result.status !== 'unavailable' && projected
      ? { ...result, valuation: projected.valuation }
      : result;
  };
}

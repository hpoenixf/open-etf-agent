type Day = `${string}-${string}-${string}`;
type Basis = 'confirmed' | 'assumed';
type Direction = 'inflow' | 'outflow' | 'transfer-in' | 'transfer-out';
type Source = Readonly<{ kind: 'synthetic' | 'manual' | 'document'; ref: string }>;
type Event = Readonly<{
  id: string;
  actor: string;
  currency: 'CNY';
  start: Day;
  end: Day;
  frequency: 'once' | 'monthly';
  amount: bigint;
  direction: Direction;
  basis: Basis;
  source: Source;
  transferId?: string;
  account?: string;
}>;
type Row = Omit<Event, 'start' | 'end' | 'frequency'> & { date: Day };
type Totals = { inflow: bigint; outflow: bigint };

const fail = (code: string): never => {
  throw new Error(code);
};
function object(value: unknown, keys: readonly string[], code: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return fail(code);
  const entry = value as Record<string, unknown>;
  if (Object.keys(entry).some((key) => !keys.includes(key))) return fail(code);
  return entry;
}
function identity(value: unknown) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,79}$/.test(value)) {
    return fail('CASH_EVENT_INVALID_IDENTITY');
  }
  return value;
}
function day(value: unknown): Day {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return fail('CASH_EVENT_DATE');
  const date = new Date(value + 'T00:00:00.000Z');
  if (
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, 10) !== value ||
    value.startsWith('0000')
  )
    return fail('CASH_EVENT_DATE');
  return value as Day;
}
function cents(value: unknown) {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,13})(?:\.\d{1,2})?$/.test(value))
    return fail('CASH_EVENT_AMOUNT');
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
}
function currency(input: unknown): 'CNY' {
  if (input !== 'CNY') return fail('CASH_EVENT_UNSUPPORTED_CURRENCY');
  return input;
}
function event(value: unknown): Event {
  const e = object(
    value,
    [
      'id',
      'actor',
      'currency',
      'start',
      'end',
      'frequency',
      'amount',
      'direction',
      'basis',
      'source',
      'transferId',
      'account'
    ],
    'CASH_EVENT_INPUT'
  );
  const start = day(e.start);
  const end = day(e.end);
  const { frequency, direction, basis } = e;
  if (
    (frequency !== 'once' && frequency !== 'monthly') ||
    end < start ||
    (frequency === 'once' && start !== end)
  )
    return fail('CASH_EVENT_PERIOD');
  if (
    direction !== 'inflow' &&
    direction !== 'outflow' &&
    direction !== 'transfer-in' &&
    direction !== 'transfer-out'
  )
    return fail('CASH_EVENT_DIRECTION');
  if (basis !== 'confirmed' && basis !== 'assumed') return fail('CASH_EVENT_BASIS');
  const inputSource = object(e.source, ['kind', 'ref'], 'CASH_EVENT_SOURCE');
  const { kind, ref } = inputSource;
  if (
    (kind !== 'synthetic' && kind !== 'manual' && kind !== 'document') ||
    typeof ref !== 'string' ||
    ref.trim() !== ref ||
    !ref ||
    Buffer.byteLength(ref) > 240 ||
    /[\u0000-\u001f]/.test(ref)
  )
    return fail('CASH_EVENT_SOURCE');
  const source: Source = { kind, ref };
  const values = {
    id: identity(e.id),
    actor: identity(e.actor),
    currency: currency(e.currency),
    start,
    end,
    frequency,
    amount: cents(e.amount),
    direction,
    basis,
    source
  } satisfies Event;
  if (direction === 'transfer-in' || direction === 'transfer-out') {
    return { ...values, transferId: identity(e.transferId), account: identity(e.account) };
  }
  if (Object.hasOwn(e, 'transferId') || Object.hasOwn(e, 'account'))
    return fail('CASH_EVENT_DIRECTION');
  return values;
}

function monthIndex(date: Day) {
  return Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
}
function lastDay(year: number, month: number) {
  if (month !== 2) return [4, 6, 9, 11].includes(month) ? 30 : 31;
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
}
function occursInMonth(anchor: Day, index: number): Day {
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  const date = Math.min(Number(anchor.slice(8)), lastDay(year, month));
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(date).padStart(2, '0')}`;
}
function serialized(row: Row) {
  const { amount, ...other } = row;
  return { ...other, amountCents: amount.toString() };
}
function totals(rows: readonly Row[]) {
  const value: Totals = { inflow: 0n, outflow: 0n };
  for (const row of rows) {
    if (row.direction === 'inflow' || row.direction === 'outflow')
      value[row.direction] += row.amount;
  }
  return {
    inflowCents: value.inflow.toString(),
    outflowCents: value.outflow.toString(),
    netCents: (value.inflow - value.outflow).toString()
  };
}

// Normalizes an explicit scenario; it does not infer unknown cash, household
// relationships, or whether a provided manual assumption is a confirmed fact.
export function projectCashEvents(input: unknown) {
  const x = object(
    input,
    ['schemaVersion', 'currency', 'from', 'through', 'events'],
    'CASH_EVENT_INPUT'
  );
  if (x.schemaVersion !== 'cash-events@1') return fail('CASH_EVENT_VERSION');
  const baseCurrency = currency(x.currency);
  const from = day(x.from);
  const through = day(x.through);
  const lo = monthIndex(from);
  const hi = monthIndex(through);
  if (through < from || hi - lo >= 600) return fail('CASH_EVENT_WINDOW');
  if (!Array.isArray(x.events) || x.events.length > 1024) return fail('CASH_EVENT_LIMIT');

  const events = new Map<string, Event>();
  for (const value of x.events) {
    const parsed = event(value);
    const prior = events.get(parsed.id);
    if (prior) {
      const fixed = (e: Event) => JSON.stringify({ ...e, amount: e.amount.toString() });
      if (fixed(prior) !== fixed(parsed)) return fail('CASH_EVENT_DUPLICATE_CONFLICT');
    } else events.set(parsed.id, parsed);
  }
  const rows: Row[] = [];
  for (const { start, end, frequency, ...fields } of events.values()) {
    for (let i = Math.max(monthIndex(start), lo); i <= Math.min(monthIndex(end), hi); i++) {
      const date = occursInMonth(start, i);
      if (date < start || date > end || date < from || date > through) continue;
      if (rows.length === 20_000) return fail('CASH_EVENT_LIMIT');
      rows.push({ date, ...fields });
    }
  }
  rows.sort((a, b) =>
    a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  );

  const transfers = new Map<string, Row[]>();
  for (const row of rows) {
    if (!row.transferId) continue;
    const key = JSON.stringify([row.date, row.transferId]);
    const group = transfers.get(key) ?? [];
    group.push(row);
    transfers.set(key, group);
  }
  const complete: {
    date: Day;
    transferId: string;
    from: string;
    to: string;
    amountCents: string;
    basis: Basis;
  }[] = [];
  const incomplete: { date: Day; transferId: string; eventId: string }[] = [];
  for (const group of transfers.values()) {
    if (group.length === 1) {
      incomplete.push({
        date: group[0].date,
        transferId: group[0].transferId!,
        eventId: group[0].id
      });
      continue;
    }
    const out = group.find((row) => row.direction === 'transfer-out');
    const incoming = group.find((row) => row.direction === 'transfer-in');
    if (
      group.length !== 2 ||
      !out ||
      !incoming ||
      out.amount !== incoming.amount ||
      out.account === incoming.account ||
      out.basis !== incoming.basis
    )
      return fail('CASH_TRANSFER_CONFLICT');
    complete.push({
      date: out.date,
      transferId: out.transferId!,
      from: out.account!,
      to: incoming.account!,
      amountCents: out.amount.toString(),
      basis: out.basis
    });
  }

  return {
    schemaVersion: 'cash-events-result@1',
    currency: baseCurrency,
    unit: 'cents',
    from,
    through,
    totals: totals(rows),
    confirmed: totals(rows.filter((row) => row.basis === 'confirmed')),
    assumed: totals(rows.filter((row) => row.basis === 'assumed')),
    events: rows.map(serialized),
    transfers: { complete, incomplete }
  };
}

// One CNY month-end scenario; cents stay exact throughout the computation.
type RecordValue = Record<string, unknown>;
function record(value: unknown): RecordValue {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Expected a JSON object');
  }
  return value as RecordValue;
}
function exactKeys(obj: RecordValue, keys: string[]) {
  for (const key of Object.keys(obj))
    if (!keys.includes(key)) throw new Error('Unknown field: ' + key);
}
function cents(value: unknown, name: string, signed = false): bigint {
  if (typeof value !== 'string' || !/^-?(?:0|[1-9]\d{0,15})(?:\.\d{1,2})?$/.test(value)) {
    throw new Error(name + ' must be a decimal CNY amount as a string, at most two decimal places');
  }
  if (!signed && value.startsWith('-')) throw new Error(name + ' must be nonnegative');
  const [whole, decimal = ''] = value.replace(/^-/, '').split('.');
  const n = BigInt(whole) * 100n + BigInt(decimal.padEnd(2, '0'));
  return value.startsWith('-') ? -n : n;
}
function money(n: bigint): string {
  const a = n < 0n ? -n : n;
  return (n < 0n ? '-' : '') + String(a / 100n) + '.' + String(a % 100n).padStart(2, '0');
}
export function cashfloor(raw: unknown) {
  const x = record(raw);
  exactKeys(x, ['currency', 'openingLiquidCash', 'floor', 'events']);
  if (x.currency !== 'CNY') throw new Error('Only one currency (CNY) is supported');
  const floor = cents(x.floor, 'floor'),
    opening = cents(x.openingLiquidCash, 'openingLiquidCash');
  if (!Array.isArray(x.events))
    throw new Error('events must be an array (use [] for no cash flows)');
  const seen = new Set<string>();
  const ignored: string[] = [];
  const events = x.events.map((item) => {
    const e = record(item);
    exactKeys(e, ['id', 'month', 'amount', 'status']);
    const id = e.id,
      month = e.month,
      status = e.status;
    if (typeof id !== 'string' || !id.trim() || seen.has(id))
      throw new Error('Missing or duplicate event ID');
    seen.add(id);
    if (!(
      month === 'monthly' ||
      (typeof month === 'number' && Number.isInteger(month) && month >= 1 && month <= 12)
    ))
      throw new Error('month must be monthly or 1–12');
    if (status !== 'confirmed' && status !== 'assumed' && status !== 'unconfirmed')
      throw new Error('status must be confirmed, assumed or unconfirmed');
    const amount = cents(e.amount, 'event.amount', true);
    if (status === 'unconfirmed' && amount < 0n)
      throw new Error('Resolve uncertain expenses or mark them as scenario assumptions');
    if (status === 'unconfirmed') ignored.push(id);
    return { id, month, status, amount };
  });
  let cash = opening;
  let tightest: { month: number; excess: bigint } | undefined;
  const months = Array.from({ length: 12 }, (_, i) => {
    const month = i + 1;
    const active = events.filter(
      (e) => e.status !== 'unconfirmed' && (e.month === 'monthly' || e.month === month)
    );
    for (const e of active) cash += e.amount;
    const excess = cash - floor;
    // Compare exact ratios, keeping the earliest month on a true tie.
    if (!tightest || excess * BigInt(tightest.month) < tightest.excess * BigInt(month))
      tightest = { month, excess };
    return {
      month,
      cash,
      active: active.map((e) => ({ id: e.id, status: e.status, amount: money(e.amount) }))
    };
  });
  const binding = tightest!;
  const openingShort = opening < floor ? floor - opening : 0n;
  const canAdd =
    binding.excess > 0n && openingShort === 0n ? binding.excess / BigInt(binding.month) : 0n;
  return {
    currency: 'CNY',
    horizonMonths: 12,
    timing: 'month-end',
    openingLiquidCash: money(opening),
    floor: money(floor),
    monthlyAdditional: money(canAdd),
    openingShortfall: money(openingShort),
    bindingMonth: openingShort > 0n ? 0 : binding.month,
    ignoredUnconfirmedIncome: ignored,
    months: months.map((m) => ({
      month: m.month,
      beforeAdditional: money(m.cash),
      afterAdditional: money(m.cash - canAdd * BigInt(m.month)),
      baselineShortfall: money(m.cash < floor ? floor - m.cash : 0n),
      events: m.active
    }))
  };
}

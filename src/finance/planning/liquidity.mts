import { z } from 'zod';
import { roundRatio } from '../../portfolio-ledger/model.mts';
import { id, ref, cents } from './budget.mts';

const currency = z.enum(['CNY', 'USD', 'EUR', 'HKD', 'GBP']);
const quote = z.strictObject({
  base: currency,
  terms: currency,
  micros: z.int().min(1000).max(1_000_000_000),
  asOf: z.iso.date(),
  expires: z.iso.date(),
  source: ref
});
const request = z.strictObject({
  asOf: z.iso.date(),
  base: currency,
  holidays: z.array(z.iso.date()).max(366),
  positions: z
    .array(
      z.strictObject({
        id,
        kind: z.enum(['cash', 'frozen', 'redemption', 'due']),
        currency,
        cents,
        valued: z.iso.date(),
        available: z.iso.date().nullable(),
        source: ref,
        quote: quote.nullable(),
        previous: z
          .strictObject({
            cents,
            quote: quote.nullable(),
            valued: z.iso.date(),
            flowLocalCents: z.int().min(-1e11).max(1e11).nullable(),
            flowBaseCents: z.int().min(-1e14).max(1e14).nullable()
          })
          .optional()
      })
    )
    .max(64)
});
function rate(base: string, local: string, q: z.infer<typeof quote> | null, on: string) {
  if (base === local) return (amount: number) => amount;
  if (!q || q.asOf > on || q.expires < on) return null;
  const direct = q.base === local && q.terms === base;
  if (!direct && !(q.terms === local && q.base === base)) return null;
  const unit = 1000000n,
    value = BigInt(q.micros);
  return (amount: number) =>
    roundRatio(BigInt(amount) * (direct ? value : unit), direct ? unit : value);
}
const day = 86400000;
export function liquidity(raw: unknown) {
  const input = request.parse(raw);
  const { asOf, base, holidays, positions } = input;
  if (new Set(positions.map((p) => p.id)).size !== positions.length)
    throw Error('Duplicate position');
  const rows = positions.map((p) => {
    if (p.valued > asOf || (p.previous && p.previous.valued >= p.valued))
      throw Error('Check valuation dates');
    if (p.kind === 'due' && !p.available) throw Error('Missing due date');
    const convert = rate(base, p.currency, p.quote, asOf);
    const value = convert?.(p.cents) ?? null;
    let available = p.kind === 'frozen' ? null : p.available;
    if (available && p.kind === 'redemption') {
      let time = Date.parse(available);
      while (
        [0, 6].includes(new Date(time).getUTCDay()) ||
        holidays.includes(new Date(time).toISOString().slice(0, 10))
      )
        time += day;
      available = new Date(time).toISOString().slice(0, 10);
    }
    const days = available === null ? null : (Date.parse(available) - Date.parse(asOf)) / day;
    const window = days === null ? null : ([7, 30, 90].find((n) => days <= n) ?? null);
    const prior = p.previous;
    const old = prior && rate(base, p.currency, prior.quote, prior.valued);
    let attribution = null;
    if (prior && old && convert && value !== null) {
      const change = value - old(prior.cents);
      const flow = prior.flowBaseCents;
      const valuation =
        prior.flowLocalCents === null ? null : old(p.cents - prior.cents - prior.flowLocalCents);
      const fx = value - old(p.cents);
      attribution = {
        changeCents: change,
        valuationCents: valuation,
        fxCents: fx,
        actualFlowCents: flow,
        residualCents: change - fx - (valuation ?? 0) - (flow ?? 0)
      };
    }
    return { ...p, effectiveAvailability: available, window, convertedCents: value, attribution };
  });
  const unconverted = rows.filter((r) => r.convertedCents === null).map((r) => r.id);
  const knownNetCents = rows.reduce(
    (n, r) => n + (r.kind === 'due' ? -1 : 1) * (r.convertedCents ?? 0),
    0
  );
  let cumulative = 0,
    complete = true;
  const windows = [7, 30, 90].map((endDay) => {
    const selected = rows.filter((r) => r.window === endDay);
    const total = (due: boolean) =>
      selected
        .filter((r) => (r.kind === 'due') === due)
        .reduce((n, r) => n + (r.convertedCents ?? 0), 0);
    const incoming = total(false),
      due = total(true);
    cumulative += incoming - due;
    if (selected.some((r) => r.convertedCents === null)) complete = false;
    return {
      endDay,
      ids: selected.map((r) => r.id),
      knownAvailableCents: incoming,
      knownDueCents: due,
      cumulativeNetCents: complete ? cumulative : null
    };
  });
  return {
    base,
    asOf,
    rows,
    windows,
    unconverted,
    knownNetCents,
    netCents: unconverted.length ? null : knownNetCents
  };
}

import { z } from 'zod';
import { id, cents } from './budget.mts';

const cell = z
  .strictObject({
    id,
    date: z.iso.date().nullish(),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .nullish(),
    kind: z.enum(['premium', 'survival', 'surrender', 'death']),
    basis: z.enum(['contract', 'guaranteed', 'illustrated']),
    cents,
    document: z.string().regex(/^[a-f0-9]{64}$/),
    page: z.int().positive(),
    row: z.int().positive()
  })
  .refine((r) => (r.kind === 'premium') === (r.basis === 'contract'));
const request = z.strictObject({ surrenderOn: z.iso.date(), rows: z.array(cell).min(1).max(2048) });

// ACT/365, x = log(1+r). Scale exponents by a common positive factor before
// summing. A single sign change in dated net flows admits at most one root.
function xirr(flows: { date: string; netCents: number }[]) {
  const rows = flows.filter((f) => f.netCents !== 0);
  const signs = rows
    .slice(1)
    .filter((v, i) => Math.sign(v.netCents) !== Math.sign(rows[i].netCents)).length;
  if (!signs) return { status: 'no-root', annualRate: null };
  if (signs > 1) return { status: 'multiple-root-risk', annualRate: null };
  const t0 = Date.parse(rows[0].date);
  const times = rows.map((r) => (Date.parse(r.date) - t0) / 86400000 / 365);
  const value = (x: number) => {
    const anchor = x < 0 ? times.at(-1)! : 0;
    return rows.reduce((n, r, i) => n + r.netCents * Math.exp(-x * (times[i] - anchor)), 0);
  };
  let low = -32,
    high = 32;
  const left = Math.sign(value(low));
  if (left === Math.sign(value(high))) return { status: 'outside-numeric-range', annualRate: null };
  for (let i = 0; i < 100; i++) {
    const mid = (low + high) / 2;
    if (Math.sign(value(mid)) === left) low = mid;
    else high = mid;
  }
  return { status: 'unique', annualRate: Math.expm1((low + high) / 2) };
}
export function surrender(raw: unknown) {
  const { surrenderOn, rows } = request.parse(raw);
  if (new Set(rows.map((r) => r.id)).size !== rows.length) throw Error('Duplicate flow');
  const scenarios = (['guaranteed', 'illustrated'] as const).map((basis) => {
    const chosen = rows.filter(
      (r) =>
        (r.basis === 'contract' || r.basis === basis) &&
        r.kind !== 'death' &&
        (r.date == null ||
          (r.kind === 'surrender' ? r.date === surrenderOn : r.date <= surrenderOn))
    );
    const issues = chosen.flatMap((r) => [
      ...(!r.date ? [r.id + ':missing-date'] : []),
      ...(!r.currency ? [r.id + ':missing-currency'] : [])
    ]);
    const currencies = new Set(chosen.map((r) => r.currency).filter(Boolean));
    if (currencies.size > 1) issues.push('mixed-currency');
    if (chosen.filter((r) => r.kind === 'surrender').length !== 1)
      issues.push('expected-one-surrender');
    if (!chosen.some((r) => r.kind === 'premium')) issues.push('missing-premiums');
    if (issues.length) return { basis, issues, evidence: chosen, xirr: null, payback: null };
    const byDate = new Map<string, number>();
    for (const r of chosen)
      byDate.set(r.date!, (byDate.get(r.date!) ?? 0) + (r.kind === 'premium' ? -r.cents : r.cents));
    let running = 0;
    const timeline = [...byDate]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, netCents]) => ({ date, netCents, cumulativeCents: (running += netCents) }));
    const lastNegative = timeline.findLastIndex((r) => r.cumulativeCents < 0);
    return {
      basis,
      issues,
      evidence: chosen,
      timeline,
      payback: lastNegative < 0 ? null : (timeline[lastNegative + 1]?.date ?? null),
      xirr: xirr(timeline)
    };
  });
  return {
    surrenderOn,
    dayCount: 'ACT/365',
    scenarios,
    excludedDeath: rows.filter((r) => r.kind === 'death').map((r) => r.id)
  };
}

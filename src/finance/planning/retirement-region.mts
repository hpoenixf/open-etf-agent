import { z } from 'zod';
import { digest } from '../../portfolio-ledger/model.mts';
import { cents, id } from './budget.mts';
import { assumptions, retirementScenario } from './retirement-scenarios.mts';

// Reviewed synthetic examples live in the code, never in the scenario request.
const date = z.iso.date();
const rule = z
  .strictObject({
    region: id,
    revision: id,
    source: z.string().trim().min(1),
    publicOn: date,
    reviewedOn: date,
    effective: date,
    expires: date,
    retiredOn: date.nullable(),
    startsAt: z.int().min(1).max(125),
    monthlyCents: cents
  })
  .refine((r) => r.publicOn <= r.reviewedOn && r.effective < r.expires);
const catalog = [
  {
    region: 'DEMO-BAY',
    revision: 'A',
    source: 'Synthetic Bay bulletin A, table 1',
    publicOn: '2025-11-01',
    reviewedOn: '2025-11-03',
    effective: '2026-01-01',
    expires: '2027-01-01',
    retiredOn: '2027-03-01',
    startsAt: 65,
    monthlyCents: 300000
  },
  {
    region: 'DEMO-BAY',
    revision: 'B',
    source: 'Synthetic Bay bulletin B, table 1',
    publicOn: '2026-12-15',
    reviewedOn: '2026-12-20',
    effective: '2027-01-01',
    expires: '2028-01-01',
    retiredOn: null,
    startsAt: 65,
    monthlyCents: 320000
  }
];
export function selectBenefit(records: unknown, region: string, on: string, asOf: string) {
  const available = z
    .array(rule)
    .parse(records)
    .filter((r) => r.region === region && r.effective <= on && on < r.expires);
  const match = available[0];
  if (
    available.length !== 1 ||
    match.reviewedOn > asOf ||
    (match.retiredOn && asOf >= match.retiredOn)
  )
    throw Error('Regional benefit unavailable');
  return match;
}
const request = z.strictObject({
  region: id,
  effectiveOn: date,
  asOf: date,
  plan: z.strictObject({ ...assumptions.shape, pension: z.never().optional() }),
  stopAge: z.int().min(0).max(125)
});
export function regionalRetirement(raw: unknown) {
  const input = request.parse(raw);
  const selected = selectBenefit(catalog, input.region, input.effectiveOn, input.asOf);
  const result = retirementScenario({
    plan: {
      ...input.plan,
      pension: {
        kind: 'specified',
        fromAge: selected.startsAt,
        monthlyCents: selected.monthlyCents
      }
    },
    path: { stopAge: input.stopAge }
  });
  return { kind: 'synthetic-cohort', rule: selected, ruleSha256: digest(selected), result };
}

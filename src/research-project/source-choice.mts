import {
  compareFundObservations,
  fundObservation,
  fundQuery,
  selectFundObservation
} from '@fundlix/data';
import { z } from 'zod';

const channel = z.object({
  failure: z
    .enum(['timeout', 'rate_limited', 'daily_limited', 'forbidden', 'offline', 'missing'])
    .optional(),
  observation: z.unknown().optional()
});
const request = z.strictObject({
  query: z.unknown(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  tolerance: z.string().regex(/^(0|[1-9]\d{0,11})(\.\d{1,12})?$/),
  primary: channel,
  backup: channel
});
type Role = 'primary' | 'backup';
// The host binds each channel to an authorized provider. Do not emit raw references or errors.
export function sourceChoice(input: unknown, permit: (role: Role) => string | null) {
  const data = request.parse(input);
  const query = fundQuery(data.query);
  if (!query.knownBy || query.metric !== 'close' || !query.fund.shareClass)
    throw Error('Expected a dated, identified closing price');
  const inspect = (
    role: Role
  ): {
    role: Role;
    status: string;
    provider?: string;
    observedOn?: string;
    unit?: string;
    metric?: string;
    currency?: string;
    value?: string | null;
    row?: ReturnType<typeof fundObservation>;
  } => {
    const provider = permit(role);
    const channel = data[role];
    if (!provider || !/^[a-z0-9-]{1,32}$/.test(provider))
      return { role, status: 'forbidden' } as const;
    if (channel.failure) return { role, provider, status: channel.failure };
    try {
      const row = fundObservation(channel.observation);
      if (row.source.provider !== provider || row.source.identityEvidence === 'request-only')
        return { role, status: 'unverified' } as const;
      const selected = selectFundObservation(query, [row]);
      if (
        row.currency !== data.currency ||
        !selected.observation ||
        row.retrievedAt.slice(0, 10) > query.knownBy!
      )
        return { role, status: 'incomparable' } as const;
      if (selected.status === 'forbidden') return { role, status: 'forbidden' } as const;
      const info = {
        role,
        provider,
        observedOn: row.observedOn,
        unit: row.unit,
        metric: row.metric,
        currency: row.currency
      };
      if (selected.status !== 'available') return { ...info, status: selected.status };
      return { ...info, status: 'available', value: row.value, row };
    } catch {
      return { role, status: 'invalid' } as const;
    }
  };
  const a = inspect('primary'),
    b = inspect('backup');
  const compare =
    a.row && b.row ? compareFundObservations(query, [a.row], [b.row], data.tolerance) : null;
  const chosen =
    compare && compare.status !== 'match' ? null : a.row ? 'primary' : b.row ? 'backup' : null;
  const sources = [a, b].map(({ row, ...fields }) => ({
    ...fields,
    adopted: fields.role === chosen
  }));
  return {
    fund: query.fund,
    on: query.on,
    knownBy: query.knownBy,
    metric: query.metric,
    currency: data.currency,
    unit: 'currency-per-share',
    tolerance: data.tolerance,
    sources,
    chosen,
    reason: compare?.status ?? (chosen === 'primary' ? 'primary-available' : a.status),
    difference: compare?.difference ?? null,
    judgment: chosen ? 'available' : 'paused'
  };
}

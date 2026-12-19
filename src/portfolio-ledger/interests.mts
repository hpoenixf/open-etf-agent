import { z } from 'zod';
import { watchJournal } from '../schedule/watch-journal.mts';

export const identity = z
  .strictObject({
    market: z.enum(['SSE', 'SZSE', 'CN-OTC', 'HKEX']),
    code: z.string().regex(/^\d{5,6}$/),
    share: z.string().regex(/^[A-Z0-9-]{1,12}$/)
  })
  .refine((f) => f.code.length === (f.market === 'HKEX' ? 5 : 6));
export type FundKey = z.infer<typeof identity>;
export const fundKey = (f: FundKey) => [f.market, f.code, f.share].join(':');
const edit = z.strictObject({ action: z.enum(['add', 'remove']), fund: identity });
type Edit = z.infer<typeof edit>;
function reduce(events: Edit[]) {
  const map = new Map<string, FundKey>();
  for (const row of events) {
    const { action, fund } = edit.parse(row);
    if (action === 'add') map.set(fundKey(fund), fund);
    else map.delete(fundKey(fund));
  }
  return map;
}
// The caller binds the authenticated workspace and supplies only authorized holdings.
export function interests(directory: string, workspace: string) {
  const journal = watchJournal<Edit>(directory, 'interests:' + z.uuid().parse(workspace));
  return {
    list: () => [...reduce(journal.read()).values()],
    change(input: unknown) {
      const event = edit.parse(input);
      return journal.update((events) => {
        const exists = reduce(events).has(fundKey(event.fund));
        return exists === (event.action === 'add')
          ? { result: false }
          : { append: event, result: true };
      });
    }
  };
}
export function researchScope(held: FundKey[], manual: FundKey[]) {
  const funds = new Map<string, { fund: FundKey; origins: string[] }>();
  for (const [origin, items] of [
    ['holding', held],
    ['manual', manual]
  ] as const) {
    for (const raw of items) {
      const fund = identity.parse(raw),
        key = fundKey(fund);
      const row = funds.get(key) ?? { fund, origins: [] as string[] };
      if (!row.origins.includes(origin)) row.origins.push(origin);
      funds.set(key, row);
    }
  }
  return {
    items: [...funds.values()],
    allocationFunds: [...funds.values()]
      .filter((r) => r.origins.includes('holding'))
      .map((r) => r.fund)
  };
}

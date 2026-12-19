import { z } from 'zod';
const name = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/);
const route = z.strictObject({
  provider: name,
  model: name,
  maxMicros: z.number().int().positive(),
  cacheSupported: z.boolean()
});
const config = z.strictObject({
  currency: z.string().regex(/^[A-Z]{3}$/),
  budgetMicros: z.number().int().nonnegative(),
  primary: route,
  cache: z.boolean().default(false),
  title: route.optional(),
  summary: route.optional(),
  'memory-candidate': route.optional()
});
const task = z.enum(['title', 'summary', 'memory-candidate', 'research', 'calculation']);
type Task = z.infer<typeof task>;
type Route = z.infer<typeof route>;
type Host = {
  authorized: (task: Task, route: Readonly<Route>, scope: 'personal' | 'public') => boolean;
  attempt: (plan: {
    task: Task;
    provider: string;
    model: string;
    promptCache: boolean;
    fallback: boolean;
    currency: string;
    maxMicros: number;
  }) => Promise<unknown>;
};
const receipt = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('never-sent') }),
  z.strictObject({
    status: z.literal('settled'),
    currency: z.string(),
    micros: z.number().int().nonnegative()
  }),
  z.strictObject({ status: z.literal('unknown') })
]);
// Opt-in budget envelope for one supervised experiment. It does not create
// provider credentials, select a live endpoint, or replace native admission.
export function auxiliaryTrial(raw: unknown, host: Host) {
  const settings = config.parse(raw);
  let remaining = settings.budgetMicros,
    blocked = false;
  async function reserve(
    kind: Task,
    destination: Route,
    scope: 'personal' | 'public',
    fallback: boolean
  ) {
    if (
      (scope === 'personal' && destination.provider !== settings.primary.provider) ||
      host.authorized(kind, Object.freeze({ ...destination }), scope) !== true
    )
      return 'denied';
    const { provider, model, maxMicros } = destination;
    if (blocked || maxMicros > remaining) return 'budget';
    remaining -= maxMicros;
    try {
      const result = receipt.parse(
        await host.attempt({
          task: kind,
          provider,
          model,
          maxMicros,
          currency: settings.currency,
          promptCache: settings.cache && destination.cacheSupported,
          fallback
        })
      );
      if (result.status === 'never-sent') {
        remaining += maxMicros;
        return result.status;
      }
      if (
        result.status === 'settled' &&
        result.currency === settings.currency &&
        result.micros <= maxMicros
      ) {
        remaining += maxMicros - result.micros;
        return 'settled';
      }
      if (result.status === 'settled') blocked = true;
    } catch {
      /* Keep the reservation when the outcome is uncertain. */
    }
    return 'unknown';
  }
  return {
    remainingMicros: () => (blocked ? 0 : remaining),
    async run(input: unknown) {
      const { kind, scope } = z
        .strictObject({ kind: task, scope: z.enum(['personal', 'public']) })
        .parse(input);
      if (kind === 'calculation') return 'local';
      const alternate = kind === 'research' ? undefined : settings[kind];
      const first = await reserve(kind, alternate ?? settings.primary, scope, false);
      if (!alternate || first !== 'never-sent') return first;
      return reserve(kind, settings.primary, scope, true);
    }
  };
}

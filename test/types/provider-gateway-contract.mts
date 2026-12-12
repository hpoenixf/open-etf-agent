import {
  failoverRouteDescriptor,
  prepareModelFailoverPlan,
  selectNextProviderRoute,
  type ModelFailoverPlan,
  type RouteDescriptor
} from '../../src/providers/failover-plan.mts';

declare const raw: unknown;
const route: RouteDescriptor = failoverRouteDescriptor('openai', { model: 'example' });
const plan: ModelFailoverPlan | null = prepareModelFailoverPlan(raw, {
  qualificationFor(candidate) {
    const routeId: string = candidate.routeId;
    return { routeId };
  }
});
if (plan) {
  const proof: string = plan.candidates[0].qualificationSha256;
  // @ts-expect-error a route is not a qualified, immutable plan entry
  plan.candidates.push(route);
  // @ts-expect-error only a bound settled failure can authorize a later attempt
  selectNextProviderRoute({ plan, failure: {} });
  void proof;
}
// @ts-expect-error not a supported route
failoverRouteDescriptor('unregistered');

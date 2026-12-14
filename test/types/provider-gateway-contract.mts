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

import { createChatGateway, normalizeChatCompletion } from '../../src/providers/chat.mts';
import { readChatStream } from '../../src/providers/stream.mts';
import type { GatewayRequest, Proposal } from '../../src/providers/contracts.mts';

const answer = normalizeChatCompletion(raw);
if (answer.kind === 'final') {
  const text: string = answer.text;
  // @ts-expect-error a final answer does not authorize tools
  void answer.calls;
  void text;
} else {
  const name: string = answer.calls[0].name;
  // @ts-expect-error tool arguments are untrusted until checked
  const amount: number = answer.calls[0].arguments.amount;
  void [name, amount];
}
declare const request: GatewayRequest;
declare const chat: ReturnType<typeof createChatGateway>;
declare const body: ReadableStream<Uint8Array>;
const results: Promise<Proposal>[] = [chat.next(request), readChatStream(body)];
// @ts-expect-error tool results must refer to a call
void chat.next({ messages: [{ role: 'tool', result: {} }], tools: [] });
// @ts-expect-error wire usage is unverified data
const usage: number = answer.usage;
void [results, usage];

import {
  createOpenAIResponsesGateway,
  validateOpenAIReasoning
} from '../../src/providers/openai-responses.mts';
import { createGeminiFreeGateway } from '../../src/providers/gemini-free.mts';
import { createFixtureGateway } from '../../src/providers/fixture.mts';
import type { ReasoningItem } from '../../src/providers/contracts.mts';
declare const opaque: unknown;
validateOpenAIReasoning(opaque);
const validated: readonly ReasoningItem[] = opaque;
declare const direct: ReturnType<typeof createOpenAIResponsesGateway>;
const continuation: Promise<Proposal> = direct.next({
  ...request,
  reasoningByCall: { first: validated }
});
// @ts-expect-error native reasoning continuation may not contain plaintext history
const invalid: ReasoningItem['summary'] = ['text'];
// @ts-expect-error only pinned model IDs are allowed
createGeminiFreeGateway({ model: 'unregistered' });
declare const free: ReturnType<typeof createGeminiFreeGateway>;
const textOnly: Promise<Extract<Proposal, { kind: 'final' }>> = free.next(request);
const fixture: Promise<Proposal> = createFixtureGateway('T3').next({
  messages: [{ role: 'user' }]
});
void [invalid, continuation, textOnly, fixture];

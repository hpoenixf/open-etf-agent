# Owner model failover: scoped Go runtime pilot and qualification policy

The operator-requested model order is OpenCode Go DeepSeek V4.1 Flash, Muse Spark 1.3 Contributor, then MiMo-V2.6-Flash, with separately qualified optional direct providers. `src/providers/failover-plan.mts` implements and tests a closed route/decision policy; it has no network, credential loading, provider-health mutation, or production activation. The private GUI keeps its current interface; an explicit, frozen Host config can enable the runtime pilot below.

## Executable Go pilot

Set the owner GUI launcher field `"goMimoFallback": "exact-go-model-not-found@1"` only after qualifying the exact models for the deployed account. The Project config records the matching `ownerGoMimoFallback` on newly admitted tasks. The pilot requires the existing official owner Go endpoint and DeepSeek V4.1 Flash as configured primary. It is off by default.

Admission settles an exact `model_not_found` rejection after validating the complete Go HTTP 404 envelope and the original attempt identity. With the existing candidate route enabled, Runtime can reserve another model attempt for the same turn. The alternate uses a distinct ordinal and ticket with the original input hash and owner fence. Both attempts consume the original root budget. At the next logical turn the original route is evaluated again.

An exact Go HTTP 429 `rate_limit_exceeded` envelope settles the rejected attempt and stops the Run on the original capacity group. Timeouts, incomplete transport replies, ambiguous HTTP envelopes and unsettled effects retain their original outcome or hold. Bounded injected-transport tests cover the Project, Runtime and SQLite Admission chain. The actual provider rejection shapes and account entitlement remain live qualification items.

## Model routing diagnostics

Use `npm run demo -- --observe <run-directory>` to read closed `model_route_boundary` events. Use `npm run research -- capacity inspect --project <project-directory> --run <run-id>` to correlate those events with original tickets and reserved ordinals.

| Boundary | Decision evidence |
| --- | --- |
| `not-dispatched` | Trusted health selected the existing authorized alternate before a model POST, or Admission declined before dispatch. A preflight route choice has no reserved ordinal. |
| `provider-rejected` | The pinned Go adapter read a bounded complete rejection and Admission tied it to the original reservation. Switching requires a matching authorized route, capacity to encode the exact input and a fresh debit. |
| `settled-response` | A complete provider response reported a non-success finish. |
| `outcome-unknown` | A dispatched attempt timed out or produced an unsealed or unverifiable reply. Its original ticket and debit are retained across worker restart. |

`priorDelivery` records committed report or answer state and observed tool dispatches. A saved report stays readable if the next model call fails. After an observed tool dispatch the existing protected delivery phase can still use an eligible alternate with an empty tool menu when all effects are settled. The operator can read the closed reason and decision labels without exposing the request hash, provider payload or response text in the timeline projection.

### v1.0.23 fixture verification

Baseline `0138a73d9b6643bbdb3f4f3416bb73119c234536`. The fixture uses Node 26.11.1 and synthetic requests through injected transports with real local Admission and Session ledgers.

```sh
node --test test/model-fallback-boundary.test.mjs test/provider-failover-runtime.test.mjs test/observe-provider-rejection.test.mjs
npm run build
```

The cases cover exact unsupported-model denial with fallback enabled, disabled and over budget, an exact shared-group rate limit, an ambiguous 429, a transport timeout, a truncated stream with observed but unsealed model output, an existing preflight route and its durable cap, an oversized target input, and a saved report followed by a rejected model attempt. Reopening a failed unknown Run in a fresh process leaves one original ticket and zero additional provider sends. The saved report retains exactly the same bytes and source citation after reopening. Live provider response shapes, recipient entitlement and billing behavior remain unverified.

## Direct OpenAI pilot

The trusted Project caller may add `ownerOpenAIResponses: {profile: "owner-gpt-6-1-terra@1", maxOutputTokens: ..., maxAttempts: ...}` to the frozen Project config, then grant `authorization.openAIApproved: true` to a separately reviewed, source-less, no-selected-memory owner request. The trusted worker must pass its separately provisioned `openAIKey` (the helper accepts only `ETF_OPENAI_API_KEY`). Do not load the key into browser code. The GUI and ordinary requests do not confer this authorization. No route is enabled by default.

The route uses a separate project-local Admission ledger, 64 KiB request body ceiling and operator-set output token limit. Each reservation counts against both the persistent project attempt cap and original Root budget without refund. Use an isolated scoped server credential per Project: this limit does not account for any use of that credential outside this Project and is not an account-wide spending limit. No OpenAI request is sent unless both Go models are definitively rejected before output. Unknown/cancelled results never trigger a new dispatch.

On successful Responses tool calls the same route owns remaining tool continuation. A closed set of bounded, opaque encrypted reasoning fragments is kept only in the private Session checkpoint to reconstitute exact tool call/result pairs and is not emitted in public responses or model logs. Requests use `store:false`, no provider-side conversation or response IDs. Tool continuation is tested across a paused worker; it is not yet qualified against the live provider. Do not enable this route until the actual runtime account, traffic/data authorization, cost and Stage verification are established.

## Provider and data boundary

| Route | Official wire route | Activation boundary |
|---|---|---|
| Go DeepSeek V4.1 Flash | `deepseek-v4.1-flash`, Chat Completions | Existing Go credential scope; model and region entitlement must match |
| Go Muse Spark 1.3 Contributor | `muse-spark-1.3-contributor`, Responses | Limited regions. Prompts and completions may train future Meta models; opt-in and host-proven **entire context is public** only. Never route ordinary production account/history/document/tool-output traffic here |
| Go MiMo-V2.6-Flash | `mimo-v2.6-flash`, Chat Completions | Separate qualified model route, same Go billing/admission group |
| Direct OpenAI | Responses, explicitly configured model | Operator selected direct OpenAI; deployment still requires the intended eligible key, authorized data scope and spending limit. Never infer provider from the key name or repurpose a key |
| Direct Gemini | OpenAI-compatible Chat Completions, explicitly configured model | Only with an activated, authorized Gemini API project/key, model checkout and enforced sending limit. Do not infer a billing cap from the AI Pro credit balance |

The first three routes and terms are documented in [OpenCode Go](https://opencode.ai/docs/console/go/). Google documents [Chat Completions compatibility](https://ai.google.dev/gemini-api/docs/openai) and [AI Pro developer benefits](https://developers.google.com/profile/help/benefits?hl=en). The chart does not establish entitlement, available balance, billing isolation, actual geographic eligibility, or wire compatibility with the whole research flow. Account-level settings default to untouched.

## Architecture precedent and release requirements

The design follows an existing pattern: the Host selects exact qualified routes, owns recipient authorization and a fresh durable retry permit, skips unavailable shared capacity groups, and preserves the original failure when proof is absent.

1. Extend the original transport to attest a complete, known no-output rejection with route, root, and exact attempt identities; settle the original admission ticket only on trustworthy evidence. A generic HTTP/edge status, partial stream, timeout, cancel, or error text is not proof. Never retry an unknown outcome; preserve remote outcome and billing as unknown.
2. Keep Admission and Session as the only owners. Bind the plan, original request projection digest, route and receipt evidence in the original Run. Each wire attempt needs its own fresh reservation/model debit/log. Disallow automatic routes for child, summary, scheduled, authorization denial, and previously observed model output. A Go model-specific outage can use the next available Go model; shared Go saturation/allowance exhaustion cannot.
3. Route qualification must cover actual multi-turn tool IDs and usage attribution, not only a text smoke. Muse needs a Responses adapter with correct stateless reasoning/tool continuation and independently demonstrated recipient safety. Direct OpenAI and Gemini must remain off until credentials, constraints and recipient scope are established; neither an API key nor a nominal credit amount is an activation permit.
4. Prove terminal rejection, healthy route, output/tool publication and replay-denial on deterministic fixtures, then separately qualify controlled exact route(s) and demonstrate failover on Stage. Review same-root continuation, cancellation between attempts, durable retry budget, new/old reader compatibility, and concurrency-group behavior before lifting the production block.

None of these release requirements are implied by the route-policy tests or public provider catalog.

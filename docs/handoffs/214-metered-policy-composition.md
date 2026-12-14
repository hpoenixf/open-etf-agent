# #214: Metered research policy belongs to composition

Baseline: draft [#219](https://github.com/hpoenixf/open-etf-agent/pull/219) at
`54f408e147ab0333145724b7c6cc4dc2b5799854`. Released
[v1.2.3](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.2.3)
(`d511d6a40819399131b8f9b3cf5d7ab302bf94d1`) is a separate baseline.
The [v1.2.3 Watch cut](v1.2.3-daily-watch-boundary.md) moved snapshot ownership;
this cut has no storage/runtime migration or deployment.

## Current and intended ownership

```text
Agent CLI ───→ Runtime composition ─→ Harness ─→ Model/Tool ports
Workspace ───→ conversation + schedule ─→ Research Project ─┘
Research Project ─→ evidence/source tools
Services ─→ saved report + occurrence + delivery receipt (different IDs)

Prior dependency: Harness ──loads directly──→ metered business rules
After the cut: Composition ──supplies loader──→ Harness
                     └─selects──→ metered business rules
```

The map below is an observed cut through the application, not an assertion that
the remaining dependencies already obey the intended boundaries.

| Responsibility | Current code and contract owner | Further replacement proof needed |
| --- | --- | --- |
| Interaction | [Agent CLI](../../src/agent/command.mts), [Workspace HTTP host](../../src/gui-host/server.mts), [progress projection](../../src/conversation/progress.mts): admitted commands, Task/Run state, original publication reads. | Shared report consumer and reconnect/stop from both a Workspace and a CLI client for the same fixed Daily occurrence. The pure Agent CLI demo is not a hosted scheduler client. |
| Service orchestration | [Native scheduling](../../src/schedule-delivery/native.mts) confirms/materializes an occurrence; [delivery service](../../src/schedule-delivery/service.mts) consumes the original report and records a separate receipt. | The same occurrence across independently selected trigger/delivery implementations and across a deployment transition. |
| Business | [Research Project](../../src/research-project/project.mts) seals task and policy bindings; [metered policy](../../src/research-project/budget-policy.mts) owns Daily limits/guidance and research decisions. | The persistence and replay tests do not prove general business template upgrades or full separation of all financial tool and chart rules. |
| Harness | [Runtime](../../src/runtime/driver.mts), [Session](../../src/session/owner.mts) and [Worker](../../src/runtime/worker.mts) own execution, admission, authorization/fencing, checkpoint and no replay. | An independently implemented engine under the same public task contract; existing private checkpoints stay with their engine. |
| Model | [Provider plan](../../src/providers/failover-plan.mts) and [Gateway](../../src/gateway.mjs) own request translation and normalized outcomes, reservations/usage remain in their original lifecycle. | Same authorized budget and contract over two fixed provider/protocol bindings; preflight capability refusal and comparison of quality/cost/latency. |
| Data and evidence | [Protected source contract](../../src/source.mjs), [result store](../../src/artifacts/result-store.mts) own source/version/physical page/fingerprint. | Two sources for one frozen fixture, original text/version/time/page preserved; unavailable old source remains explicitly unavailable. |

PostgreSQL is a supporting plane, not a seventh layer. Authority over task
claim, original output and outbound delivery stays separate. The isolated
PostgreSQL acceptance does not prove a production database or two-replica
rollout. Observability/Eval are cross-cutting. Neither Redis nor another
container runtime is introduced for this cut.

## One dependency removed

`runtime/driver.mts` now obtains the metered policy from its composed loader,
after profile validation. The default [composition entry](../../src/runtime.mjs)
supplies the original policy lazily. Ordinary, no-key Agent usage never loads
it; the allowed tool definitions, hard budgets, settled effects, unknown
requests and receipt behavior stay with the original owners. The production
policy selector and durable profile IDs are unchanged; this cut does not
expose a runtime trading or provider switch. The structural consumer contract lives in
[Runtime contracts](../../src/runtime/contracts.mts) and only lists the
queries used by the driver. The late filing finalizer is supplied through
the same composition entry, without loading it for an ordinary or Daily run.

## Exact isolated proof

Run the fixture-only A/B alongside the original unknown-outcome cases with
`OPEN_ETF_TEST_POSTGRES_URL` set to disposable PostgreSQL:

```bash
node --test --test-concurrency=1 test/postgres-runtime-daily-brief.test.mjs \
  test/daily-brief-budget.test.mjs test/agent-entry-boundary.test.mjs \
  test/runtime-execution-profile.test.mjs test/conversation-progress-replay.test.mjs
```

A is the existing metered rule. B supplies an alternate implementation of
the same Daily turn rule, only in the child test process. The test fails
unless B executes. A and B use identical fixed question, local time, owner
configuration, model limit, original publication path and synthetic reply.
B is contract-equivalent, so both use the same existing profile version;
this does not permit changing policy semantics under an existing version.

With B, the normal Worker must complete exactly one provider fixture call,
publication and delivery attempt. A new Worker using A reads back the
same Run and original report; cold and repeated sweeps add zero calls,
publications or deliveries and the original usage and receipt stay unchanged.
Changing the task next does not replay the completed occurrence. In the
unknown-outcome variants the result is not replayed whether the original
publication settled or the transaction rolled back.

Verification on Node 26.11.1 and an isolated, restricted PostgreSQL 17.12 role:
6/6 Daily and budget cases (including alternate B and both unknown outcomes),
plus 13/13 Agent entry, progress and profile checks. Strict TypeScript and
changed-file ESLint/Prettier passed. No paid requests, external deliveries
or hosted actions occurred.

This proves the **Runtime/business policy** seam through the Daily entry
with simulated outbound effects. It does not certify changing a rule while
an active run owns it, configurable live provider/harness switching, source
replacement, two-replica cutover, hosted rollout, or all of #214.

## What remains under #214

1. **Interaction × service (#179 evidence):** run one accepted Daily
   occurrence through Web and a small CLI reader using the same IDs, event
   cursor, publication receipt and read authorization. Force disconnect,
   stop request and terminal read without a duplicate charge or send.
2. **Business × source:** two data/Evidence providers, the same source
   version, cutoff, permissions and bounded budget. Read the old original
   after each switch. If that version is unavailable, report that explicitly;
   never fill the old citation from the new source.
3. **Model × Harness:** pin model capabilities and result/usage envelope;
   separately swap the engine with the original tool grants. Record
   implementation version for new Runs, drain existing checkpoints with
   their original engine, and make rollback select new work only.
4. **Persistence × topology (#218 evidence):** on disposable PG-only
   infrastructure, rehearse one → two → one workers with fencing,
   outcome-unknown receipt handling and unchanged original reports after
   restart. Do not introduce a second persistence mode just to demonstrate
   rollback. Observe identity, implementation, latency and fixture usage
   across all four gates without collecting private content.

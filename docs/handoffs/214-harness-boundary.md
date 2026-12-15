# #214: Swapping the execution loop on admitted daily briefs

## Scope and cutover

[Project](../../src/research-project/project.mts) now accepts an explicit
`harness: 'single-call@1'` on a new daily brief (`dailyBriefBudget: true`).
Omission keeps the native loop on new work. The choice is frozen on the
Task and in the original Session's `execution-loop` adapter binding; Work
cannot override it. Changing an existing native Task to B is refused. To
roll back, omit the option on **new** submissions and keep B installed until
its admitted Runs have drained. Unknowns retain their existing owner and
reservation. Do not migrate in-flight checkpoints, release unknowns or
resubmit a Task to switch loops.

[Single-call](../../src/runtime/single-call-loop.mts) owns a separate
model → one tool → next turn / final state machine. It checks the deadline,
cancellation and round cap, consumes an already committed result on restart
and refuses a batch before the first tool. It does not invoke the native
loop. Both use the same [driver operations](../../src/runtime/driver.mts)
for proposals, fenced tool effects and publication. The version identifies
the progression rules; both use the existing Session checkpoint codec.
Only the dedicated, non-trial Daily Worker can select B for labeled Daily
briefs. Ordinary chat, other Task profiles and the hosted product are not
qualified by this rehearsal.

[The regression](../../test/postgres-runtime-daily-harness-swap.test.mjs)
uses the same Project, question, tool menu, HTML, time, permissions and
budget. A completes, B pauses at a committed tool result, A is selected for
new work, and B resumes its own Run. Each completed Run uses two synthetic
model calls, one tool and one original publication. Reopening A and B
checks the original bytes, citation and receipts without a new request.
Negative controls cover a mismatched binding, an unsupported task, a batch,
cancellation after proposal sealing and an unknown model response with no
replay. No mail or paid model is involved. This is a bounded execution
replacement, not a production parity or delivery test.

```bash
node --test test/postgres-runtime-daily-harness-swap.test.mjs
```

Without the disposable PostgreSQL fixture this exercises the offline Project
store. The [PostgreSQL gate](../../scripts/acceptance/v118-postgres.sh) picks
up the same test with the restricted runtime role and checks that no local
database files are created.

## Dedicated Worker handoff and rollback

[The PostgreSQL topology regression](../../test/local-gui-scheduled-worker-role.test.mjs)
drives the same labeled Daily Watch through native A, single-call B and native
A again in separate local processes. The question, synthetic HTML, model
adapter, available tools and budget are unchanged; each occurrence has its
own scheduled date and Run. The database and Project directory are shared.

- While A holds the first Run, a second Worker is refused. When the synthetic
  relay has accepted but not acknowledged the delivery, A is killed. B reads
  the original Run/report, source bytes and timestamp, capacity record and
  unknown email intent/attempt without requesting the model, source or relay.
- B owns the next occurrence. Shutdown waits for B's pending delivery, with
  its original Run still readable; A cannot acquire leadership until B
  settles and releases it. A only processes the following day. The earlier
  Run IDs, publication receipts, source bytes, usage and delivery state stay
  unchanged. The unknown attempt is not resubmitted.
- Build the browser assets and run
  `bash scripts/acceptance/v118-postgres.sh`. That gate already includes the
  topology test, the Daily Harness/source swap tests and the cross-client
  reconnect test. Model, web evidence and email are deterministic fixtures;
  there are no paid requests or actual deliveries.

This proves single-active handoff against one PostgreSQL workspace and shared
Project storage, not active-active, cross-host storage failover or a hosted
deployment. The [cross-client test](214-daily-cross-client-proof.md) treats
the Research CLI as an authenticated local reader and cancellation entry,
not a browser event-stream client. [Model protocol replacement](../../test/postgres-runtime-model-protocol-swap.test.mjs)
uses a fixed research Task, not a production route change or a second supported
Daily model route. The ordinary-chat/Agent Harness, transport replacement on
real services and a new storage engine are outside these results.

## Earlier boundary audit

Audited against [`46eacb0dc9d795e10b41691355f4f394f6490acd`](https://github.com/hpoenixf/open-etf-agent/tree/46eacb0dc9d795e10b41691355f4f394f6490acd).
This slice adds checks, not an execution engine, adapter registry, persisted
profile, deployable service, or change to runtime behavior.

## Original wiring

- [Research Project](../../src/research-project/project.mts) assembles the
  native Runtime input, creates the frozen task and dispatches directly through
  [Runtime composition](../../src/composition/runtime.mts) and
  [Worker](../../src/runtime/worker.mts). Schedule confirmation/materialization
  is tied to the original Session contract, not a second engine.
- The pure Agent [fixture and JSONL commands](../../src/agent/command.mts)
  both call [`runLocal`](../../src/agent/run.mts), which calls the same
  Runtime's `run`. In the JSONL case [the caller supplies proposals](../../src/agent/proposals.mts);
  the driver still owns proposal validation, tool execution, loop, evidence and
  result handling. It is not a second Harness. Neither a model gateway,
  evidence transport, policy implementation nor a separate Worker process is a
  distinct engine.
- That revision had no second implementation with equivalent Project,
  Session/Admission, tool grant, checkpoint, cancellation and original
  publication contracts. A wrapper that just forwards the four methods to the
  same driver would add ceremony without proving independent replacement, so
  this slice does not add one.

The AST guard prevents Runtime source from directly importing the retired
concrete metered rules or filing finalizer, including wrappers, type-only edges,
re-exports and deferred imports. A computed import must be composed outside
Runtime rather than obscuring that dependency. The fixture and JSONL Agent
entries still run their real Tool/MCP/receipt regression checks with product
implementation loads denied. Four explicitly identified shared leaves
(`needs-input`, `needs`, `delivery-contract` and `delivery-parts`) remain
readable: they project needs and committed parts, but do not own a Project,
database or scheduler. A load of the Project owner, Workspace, or delivery
service is rejected in the pure Agent entry checks.

An ordinary production `--list` still statically resolves `pg` through
Runtime → Admission owner → Session owner → PostgreSQL transaction support.
The test redirects those imports to a sentinel whose client/pool constructor
always fails, denies the actual PG package and `node:sqlite` loads, and runs
both pure entry modes. Its negative controls try the Project owner, SQLite,
and a PostgreSQL client. This is evidence those entry modes don't open a
database. It is not a claim that the current distributed module graph can
omit the pg dependency, nor an application-wide ban on all business data or
tools. PostgreSQL-specific lazy linking can be a separate governance cut.

## Minimum actionable Project contract

| Operation | Consumer input/output | Preserved owner |
| --- | --- | --- |
| Submit | Frozen task reference, confirmed source/evidence scope, authorization, budget and versioned execution binding. Return the existing admitted Task/Run IDs or a definite refusal before dispatch. | Project freezes task intent and IDs; Admission binds the grant/limits/fence. An engine is not allowed to allocate its own replacement identity. |
| Inspect | Read a Task/Run reference under the original project authorization. Expose active/interrupted/cancellation/terminal state and verified publication/receipt references, not engine-private checkpoint contents. | Project/Session own state and read authority; Publication remains the source of original body/receipt. Cursors and model results are not access grants. |
| Cancel | Idempotently record a cancellation request against that same admitted Run, with a stop acknowledgment distinct from request acknowledgment and from a previously published outcome. | Original Session owns cancellation and fences. A cancellation does not refund, replay or silently resolve a dispatched unknown effect. |
| Work | Execute only the previously admitted Run with its granted capabilities, original lease, budget and evidence access. Publish only through the original owners; return safe observable progress/outcome. | Session owns claims/checkpoints and recovery; budget, effect/usage receipts, and Publication/delivery remain original owners, not a second engine ledger. |

The candidate binding point is Project's assembly of an admitted task,
immediately before Work selects the execution implementation. Scope checks,
occurrence identity, source bytes/versions and original publication reads
stay on the Project/owner side of the boundary. Leave scheduled confirmation
and materialization with the existing Session owner. Do not introduce a
new persistent abstraction until a viable second engine lets us remove a real
coupling.

For a cutover, freeze implementation and checkpoint protocol version at
admission. New runs may opt into B; running A keeps its own private checkpoints
and lease until settled or explicitly left held. A rollback selects A only for
new work and drains admitted B with B. Never feed one engine the other's private
checkpoint or re-admit old runs; if the owning implementation or original
outcome is unavailable, show a held/unavailable state and preserve receipts
and reservations. Retire an implementation only after checking in-flight and
unknown ownership. Read-only original results outlive both implementations.

The required proof for a real B is a same-question, same-evidence, same-budget
A → B → A rehearsal driven through this same Project contract, including
cancellation, original report readback, and unknowns that do not replay or
redeliver. Existing [policy](214-metered-policy-composition.md) and
[cross-client](214-daily-cross-client-proof.md) evidence is useful but not
execution-engine parity. That baseline lacked the second loop exercised above.

```bash
node --test --test-concurrency=1 test/runtime-composition-boundary.test.mjs \
  test/agent-entry-boundary.test.mjs test/runtime-execution-profile.test.mjs \
  test/worker-composition.test.mjs test/conversation-progress-replay.test.mjs
```

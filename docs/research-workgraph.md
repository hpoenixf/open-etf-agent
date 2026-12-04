# B — Dependent parallel deep research on existing Run (WIP)

`research-workgraph@1` is a **planning and observation contract**, not a second scheduler or Run persistence implementation. The existing native Root Run / Session / Admission / `child-execution@2` remain the only owners of leases, actual model/tool reservations, provider dispatches, Child cancellation, recovery and publication. No new gateway or timer is created.

A frozen JSON plan contains one rootRunId, a bounded global `budget`, `maxConcurrent`, and immutable units with `{id,kind,question,documents,dependsOn,allocation,onDependencyFailure}`. Planning rejects cycles, missing dependencies, excessive combined reservations and unauthorized shapes. `advanceResearchWorkgraph` computes a single ready batch and invokes an adapter belonging to that same original Root; `reserve` must commit the same original Child call identity *before* any dispatch. `start` must call the existing `spawn_child` path, and `reconcile` only the existing original Child/Session proof. The coordinator cannot grant authority or retry unknown requests. Finished branches supply provenance-only evidence; failed/unknown branches remain explicit in partial summaries.

Example offline validation:

```sh
node src/research-workgraph-cli.mjs validate --plan plan.json
node src/research-workgraph-cli.mjs inspect --plan plan.json --checkpoint original-root-checkpoint.json
node src/research-workgraph-cli.mjs summarize --plan plan.json --checkpoint original-root-checkpoint.json
node --test test/research-workgraph.test.mjs
```

**Qualification boundary:** Synthetic adapter tests demonstrate original evidence / period math / peer checks overlapping and synthesis waiting, failure isolation, unknown non-replay and budget/cycle/Run-identity rejection. A production adapter wired into the native `spawn_child` host, real provider authorization and cross-process persisted Root checkpoint remain integration gates; the library alone does not claim live multi-agent execution or real financial fact quality.

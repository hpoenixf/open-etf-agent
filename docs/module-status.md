# Six-layer module status

[简体中文](module-status.zh-CN.md) · [README](../README.md#module-map)

Reviewed version: **v1.3.3**. [Fixed code baseline](https://github.com/hpoenixf/open-etf-agent/tree/0c9ba222f179f13997664724951285c7df80707d) · [Version evidence and limits](handoffs/v1.3.3-sanitized-acceptance-diagnostics.md).

Implementation, offline checks, live workflows, release and deployment are different facts. This is not a per-module qualification checklist; modules can span layers.

## L1 · Inputs & triggers

### CLI · Bounded public implementation

Task entry. **Offline demo / explicit submit**.  [Agents in 15 Minutes](https://hpoenixf.com/eff-agent-article/en/articles/agent-in-15-minutes) (overview) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/cli.mjs) · [Scope guide](scheduled-tasks.md)

### Research Project · Bounded public implementation

Research templates and saved results. **Frozen inputs; local CLI organization**.  [Bring Your Own Documents to an Agent: From the First Report to a Resumable Research Project](https://hpoenixf.com/eff-agent-article/en/articles/open-etf-agent-research-project-workshop) (workshop) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/research-project/project.mts) · [Scope guide](scheduled-tasks.md)

### Research Materials · Bounded public implementation

Material versions & selection. **Removal does not revoke admitted Runs**.  [Why a Research Report Must Become an Asset Before an Agent Can Reuse It](https://hpoenixf.com/eff-agent-article/en/articles/agent-research-assets-identity-version-lifecycle) (module-article) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/research-project/materials.mts) · [Scope guide](scheduled-tasks.md)

### Schedule · Bounded public implementation

Dedicated daily loop and rollback. **Real DB; synthetic model and mail**.  [Agents Don't Need to Think Continuously: How Research Continues on Schedule After a Conversation Ends](https://hpoenixf.com/eff-agent-article/en/articles/agent-autonomous-scheduled-research) (module-article) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/schedule-delivery/service.mjs) · [Scope guide](scheduled-tasks.md)

### Daily Research Watch · Bounded public implementation

Independent brief evidence windows. **Synthetic sources; no live mail**.  [Agents Don't Need to Think Continuously: How Research Continues on Schedule After a Conversation Ends](https://hpoenixf.com/eff-agent-article/en/articles/agent-autonomous-scheduled-research) (module-article) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/schedule/daily-watch.mts) · [Scope guide](scheduled-tasks.md)

## L2 · Identity, session & context

### Session · Bounded public implementation

Checkpoint transition proof. **Session owns final fenced writes**.  [Agent Execution Identity Panorama: From a Conversation to Model Turns—What Actually Continues?](https://hpoenixf.com/eff-agent-article/en/articles/agent-task-session-run-worker-schedule) (overview) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/session/checkpoint-transition.mts) · [Scope guide](project-context.md)

### Conversation · Bounded public implementation

Resume progress on the original run. **Disconnect does not cancel the run**.  [Keep Chatting Is Not Keep Executing: Agent Conversation Admission and Task Continuation](https://hpoenixf.com/eff-agent-article/en/articles/agent-conversation-admission-task-continuation) (module-article) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/conversation/progress.mts) · [Scope guide](project-context.md)

### Temporal · Bounded public implementation

Pin task time. **Zone anchor, not market calendar**.  [When an Agent Says “Today,” Which Day Does It Mean? Task Time, User Time, and Market Sessions](https://hpoenixf.com/eff-agent-article/en/articles/agent-temporal-semantics-market-calendar) (module-article) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/runtime/temporal.mts) · [Scope guide](project-context.md)

### Context · Bounded public implementation

Optional Owner history reference. **No PDF or scheduled attachment**.  [Agent Context Governance Panorama · Practice: From the First Request to Long-Term Memory](https://hpoenixf.com/eff-agent-article/en/articles/agent-context-governance-actions) (overview) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/recent-context/dispatch.mts) · [Scope guide](project-context.md)

### Compaction · Bounded public implementation

Typed context compaction. **Opt in; keep originals and final slot**.  [When Context Is Nearly Full, Why Can't We Simply Ask a Model to Summarize History?](https://hpoenixf.com/eff-agent-article/en/articles/agent-main-run-context-compaction) (module-article) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/runtime/compaction.mts) · [Scope guide](project-context.md)

### Memory · Bounded public implementation

Pin, pause, restore or forget. **Exact selection or temporary opt-out**.  [The Full Lifecycle of Agent Memory: From Remembering Preferences to Safe Forgetting](https://hpoenixf.com/eff-agent-article/en/articles/026-agent-memory-forget-durable-effects) (module-article) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/memory/library.mts) · [Scope guide](project-context.md)

### Human Interaction · Bounded public implementation

Clarify, reply, resume the same Run. **Eligible owner research, not approvals**.  [After an Agent Asks the User: Returning a Durable Human Response to the Original Research](https://hpoenixf.com/eff-agent-article/en/articles/agent-durable-human-interaction-response-adoption) (module-article) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/human/response.mts) · [Scope guide](project-context.md)

### Specialist Profile · Bounded public implementation

Freeze specialist profiles. **Inherit original task boundaries**.  [A Custom Expert Should Be More Than a Prompt Field](https://hpoenixf.com/eff-agent-article/en/articles/agent-custom-expert-from-prompt-to-recovery) (module-article) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/child/specialist-profiles.mts) · [Scope guide](project-context.md)

### Skill · Bounded public implementation

Explicit or optional auto Skill. **Instructions add no authority**.  [How Is a Skill Different from a Prompt? From Loading to Script Execution](https://hpoenixf.com/eff-agent-article/en/articles/agent-skill-from-markdown-to-callable-research) (module-article) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/skills/catalog.mts) · [Scope guide](project-context.md)

## L3 · Agent decisions & execution

### Worker · Bounded public implementation

Async leases and original readback. **Unknown outcomes never replay**.  [Agent Deep Dive: From One Report to Durable Execution and Specialist Collaboration](https://hpoenixf.com/eff-agent-article/en/articles/open-etf-agent-v010-system-design) (open-walkthrough) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/runtime/worker.mts) · [Scope guide](child-lifecycle.md)

### Admission · Bounded public implementation

Durable admission and async queue. **Legacy transaction paths remain**.  [Why the Next Model Request Still Queues After HTTP 200: Provider Admission, Leases and Unknown Occupancy](https://hpoenixf.com/eff-agent-article/en/articles/agent-provider-admission-capacity-lease) (module-article) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/admission/owner.mts) · [Scope guide](child-lifecycle.md)

### Gateway · Bounded public implementation

Explicit ordinary chat first hop. **Existing grants; no unknown replay**.  [Inside an Agent’s Provider Layer: Why a Unified API Still Needs Shared Admission](https://hpoenixf.com/eff-agent-article/en/articles/agent-provider-architecture-and-admission) (module-article) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/providers/chat.mts) · [Scope guide](child-lifecycle.md)

### Runtime · Bounded public implementation

Original-Run recovery proof. **Cold read cannot redispatch work**.  [A Research Agent Needs More Than Tools: How Model, Harness, and Loop Work Together](https://hpoenixf.com/eff-agent-article/en/articles/etf-agent-model-harness-research-loop) (overview) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/runtime/recovered-history.mts) · [Scope guide](child-lifecycle.md)

### Hooks · Bounded public implementation

Execution hooks. **Original control plane applies**.  [From Claude and Pi to Codex: Running Multi-Ecosystem Hooks Inside Our Agent Runtime](https://hpoenixf.com/eff-agent-article/en/articles/agent-multi-ecosystem-hook-execution) (module-article) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/tools/hooks.mts) · [Scope guide](child-lifecycle.md)

### Run Control · Bounded public implementation

Typed cancellation proof and outcome. **Original import and authority retained**.  [When Every Module Can Say No: Agent Run Termination, Stage Budgets, and Safe Recovery](https://hpoenixf.com/eff-agent-article/en/articles/agent-veto-authority-and-run-termination) (module-article) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/runtime/run-control.mts) · [Scope guide](child-lifecycle.md)

### Main → Child · Bounded public implementation

Delegate, inspect, cancel. **Original Session / Root budget**. This is an existing owner’s call-site, not another independent module. [Subagent Panorama: Independent Context, Specialist Work and Real Handoffs](https://hpoenixf.com/eff-agent-article/en/articles/agent-subagent-context-specialization) (overview) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/child/execution.mts) · [Scope guide](child-lifecycle.md)

### Child Lifecycle · Bounded public implementation

Independent child lifecycle. **Late-result fence / cold recovery**.  [Subagent Panorama: Independent Context, Specialist Work and Real Handoffs](https://hpoenixf.com/eff-agent-article/en/articles/agent-subagent-context-specialization) (overview) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/child/execution.mts) · [Scope guide](child-lifecycle.md)

### Action Confirmation · Bounded public implementation

Review and confirm explicit actions. **CLI reminders and one-time adapter**.  [After an Agent Asks the User: Returning a Durable Human Response to the Original Research](https://hpoenixf.com/eff-agent-article/en/articles/agent-durable-human-interaction-response-adoption) (module-article) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/actions/confirmation.mts) · [Scope guide](child-lifecycle.md)

## L4 · Tools & domain capabilities

### Tool Host · Bounded public implementation

Original Child refusal proof. **Proof cannot execute or charge**.  [From Tool Invocation to Model Input: Connecting an Agent's Observability Chain](https://hpoenixf.com/eff-agent-article/en/articles/agent-tool-lifecycle-and-model-input) (module-article) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/tools/child-refusals.mts) · [Scope guide](local-knowledge.md)

### MCP · Bounded public implementation

Retire stale tools per connection. **New scope; no uncertain call replay**.  [From Connecting MCP to Actually Using Its Tools: Building an End-to-End Agent Integration Path](https://hpoenixf.com/eff-agent-article/en/articles/mcp-host-from-discovery-to-consumption) (module-article) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/mcp/session.mts) · [Scope guide](local-knowledge.md)

### Trusted Plugin · Bounded public implementation

Trusted local extension. **Not a JavaScript sandbox**.  [How Agent Extensions Enter the Host: Plugin Lifecycle and Runtime Boundaries](https://hpoenixf.com/eff-agent-article/en/articles/020-agent-extension-host-smartphone) (module-article) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/tools/plugins.mts) · [Scope guide](local-knowledge.md)

### Web Acquisition · Bounded public implementation

Separate original reads and links. **Opt-in; existing access rules apply**.  [From Finding Pages to Reading Further: How We Taught an Agent to Browse the Web](https://hpoenixf.com/eff-agent-article/en/articles/021-agent-web-research-from-search-to-deep-reading) (module-article) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/web/acquisition.mts) · [Scope guide](local-knowledge.md)

### PDF · Bounded public implementation

Local source-bound PDF research. **Explicit consent; text layer only**.  [From Being Able to Read to Being Able to Research: Evolving PDF into Traceable Multimodal Evidence](https://hpoenixf.com/eff-agent-article/en/articles/024-agent-pdf-from-text-to-evidence) (module-article) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/gui-host/live-config.mts) · [Scope guide](local-knowledge.md)

### Result / ResultRef · Bounded public implementation

Originals and exact references. **Source version ≠ selection**.  [Why Tool Results Should Not All Enter Model Context](https://hpoenixf.com/eff-agent-article/en/articles/tool-results-outside-model-context) (module-article) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/artifacts/result-store.mts) · [Scope guide](local-knowledge.md)

### Retrieval · Bounded public implementation

Find and reread sources. **Search hit ≠ acquired original**.  [The RAG Lifecycle: From Document Ingestion to Cited Answers](https://hpoenixf.com/eff-agent-article/en/articles/agent-knowledge-retrieval-end-to-end) (overview) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/memory/retrieval.mts) · [Scope guide](local-knowledge.md)

### Knowledge · Bounded public implementation

Versioned local sources & page reads. **Local index; no shared vector service**.  [The RAG Lifecycle: From Document Ingestion to Cited Answers](https://hpoenixf.com/eff-agent-article/en/articles/agent-knowledge-retrieval-end-to-end) (module-article) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/knowledge/current.mts) · [Scope guide](local-knowledge.md)

### Calculation · Bounded public implementation

Typed calculation result contract. **Same arithmetic and output bytes**.  [Agent Deep Dive: From One Report to Durable Execution and Specialist Collaboration](https://hpoenixf.com/eff-agent-article/en/articles/open-etf-agent-v010-system-design) (open-walkthrough) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/core/calculation.mts) · [Scope guide](local-knowledge.md)

### Child Results · Bounded public implementation

Return sources and advice. **Advice is not original evidence**.  [How Do We Know the Main Agent Actually Used a Specialist’s Findings?](https://hpoenixf.com/eff-agent-article/en/articles/agent-subagent-contribution-evidence) (module-article) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/artifacts/child-results.mts) · [Scope guide](local-knowledge.md)

## L5 · Publication & delivery

### Main → Report · Bounded public implementation

Consume sources, save report. **Completion claims need receipts**. This is an existing owner’s call-site, not another independent module. [Start with a Report You Can Read Back: Open ETF Agent v0.1](https://hpoenixf.com/eff-agent-article/en/articles/open-etf-agent-v01-first-readable-report) (open-walkthrough) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/artifacts/report.mts) · [Scope guide](report-review.md)

### Report · Bounded public implementation

Immutable report readback. **Bytes, manifest and original receipt**.  [Start with a Report You Can Read Back: Open ETF Agent v0.1](https://hpoenixf.com/eff-agent-article/en/articles/open-etf-agent-v01-first-readable-report) (open-walkthrough) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/artifacts/report.mts) · [Scope guide](report-review.md)

### Financial Report · Bounded public implementation

Recompute a page-pinned report. **CLI only; no model or OCR**.  [Start with a Report You Can Read Back: Open ETF Agent v0.1](https://hpoenixf.com/eff-agent-article/en/articles/open-etf-agent-v01-first-readable-report) (open-walkthrough) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/finance/report/financial-report-report.mjs) · [Scope guide](report-review.md)

### Artifact / Revision · Bounded public implementation

Save immutable revisions. **File exists ≠ published answer**.  [A Report Is Generated: Why Can’t It Be Shared Yet?](https://hpoenixf.com/eff-agent-article/en/articles/agent-artifact-version-access-sharing) (module-article) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/artifacts/store.mts) · [Scope guide](report-review.md)

### Publication · Bounded public implementation

Durable sections and revisions. **Ordered recovery is opt-in**.  [The Agent Has Generated an Answer. Why Does It Still Need a Separate Publication System?](https://hpoenixf.com/eff-agent-article/en/articles/019-agent-answer-publication) (module-article) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/artifacts/publication.mts) · [Scope guide](report-review.md)

### Report Review · Bounded public implementation

Review frozen report text. **Advisory review, not certification**.  [After the report: source checks, specialist work, and independent review](https://hpoenixf.com/eff-agent-article/en/articles/open-etf-agent-report-review-workshop) (workshop) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/artifacts/review.mts) · [Scope guide](report-review.md)

## L6 · User interfaces

### Loopback Reader · Bounded public implementation

Read reports and attachments. **Local HTTP, not full Web UI**.  [Agent Deep Dive: From One Report to Durable Execution and Specialist Collaboration](https://hpoenixf.com/eff-agent-article/en/articles/open-etf-agent-v010-system-design) (open-walkthrough) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/reader/server.mts) · [Scope guide](module-guide.md)

### Local Research GUI · Bounded public implementation

PostgreSQL-backed local Workspace. **Optional no-key Compose trial**. This is an existing owner’s call-site, not another independent module. [Keep Chatting Is Not Keep Executing: Agent Conversation Admission and Task Continuation](https://hpoenixf.com/eff-agent-article/en/articles/agent-conversation-admission-task-continuation) (module-article) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/gui-host/server.mts) · [Scope guide](module-guide.md)

### Account Site · Bounded public implementation

Invited login and isolated Projects. **Optional; public TLS not qualified**.  [Agent Deep Dive: From One Report to Durable Execution and Specialist Collaboration](https://hpoenixf.com/eff-agent-article/en/articles/open-etf-agent-v010-system-design) (overview) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/account/site.mts) · [Scope guide](module-guide.md)

### CLI Delivery Eval · Bounded public implementation

Replay and compare saved fixtures. **Offline; not answer-quality scoring**. This is an existing owner’s call-site, not another independent module. [Start with a Report You Can Read Back: Open ETF Agent v0.1](https://hpoenixf.com/eff-agent-article/en/articles/open-etf-agent-v01-first-readable-report) (open-walkthrough) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/public-eval-cli.mjs) · [Scope guide](module-guide.md)

### Portable Report Bundle · Bounded public implementation

Read the saved body offline. **Public citations and checksums**. This is an existing owner’s call-site, not another independent module. [Start with a Report You Can Read Back: Open ETF Agent v0.1](https://hpoenixf.com/eff-agent-article/en/articles/open-etf-agent-v01-first-readable-report) (open-walkthrough) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/report-bundle-cli.mjs) · [Scope guide](module-guide.md)

### ETF Snapshot Compare · Bounded public implementation

ETF comparison and HTML export. **Local JSON/CSV; no fetching**. This is an existing owner’s call-site, not another independent module. [Start with a Report You Can Read Back: Open ETF Agent v0.1](https://hpoenixf.com/eff-agent-article/en/articles/open-etf-agent-v01-first-readable-report) (open-walkthrough) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/etf-compare-cli.mjs) · [Scope guide](module-guide.md)

### Skill Author Preflight · Bounded public implementation

Preview the exact method text. **Host authority stays separate**. This is an existing owner’s call-site, not another independent module. [How Is a Skill Different from a Prompt? From Loading to Script Execution](https://hpoenixf.com/eff-agent-article/en/articles/agent-skill-from-markdown-to-callable-research) (module-article) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/skill-preflight-cli.mjs) · [Scope guide](module-guide.md)

### Self-host Recovery · Bounded public implementation

Rehearse pinned release recovery. **Isolated fixtures; no hosted promotion**. This is an existing owner’s call-site, not another independent module. [Agent Deep Dive: From One Report to Durable Execution and Specialist Collaboration](https://hpoenixf.com/eff-agent-article/en/articles/open-etf-agent-v010-system-design) (open-walkthrough) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/docs/deployment-recovery.md) · [Scope guide](module-guide.md)

### Guest Session · Bounded public implementation

Transient guest chat and model route. **Off by default; no owner data**.  [Account identity and private research scope](https://hpoenixf.com/eff-agent-article/en/articles/agent-account-identity-private-scope) (module-article) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/guest/site.mts) · [Scope guide](module-guide.md)

### Owner Portfolio · Bounded public implementation

Local ledger, look-through, scenarios. **Local input; no hosted GUI**.  [Account identity and private research scope](https://hpoenixf.com/eff-agent-article/en/articles/agent-account-identity-private-scope) (module-article) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/blob/0c9ba222f179f13997664724951285c7df80707d/src/portfolio-ledger/cli.mjs) · [Scope guide](module-guide.md)

[All historical versions](module-guide.md#versions) · [Independent article coverage qualification](articles-and-code.md)

Maintenance: edit module-status.json, then run npm run docs:sync. Review scope and evidence before updating reviewedVersion; never merely relabel an old snapshot.

<a id="english"></a>

<p align="center"><strong>English</strong> | <a href="README.zh-CN.md">简体中文</a></p>

<a id="open-etf-agent"></a>

# Fundlix

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/fundlix-logo-dark.svg" />
    <img src="docs/assets/brand/fundlix-logo.svg" alt="Fundlix" width="246" />
  </picture>
</p>

<p align="center">
  <a href="https://github.com/hpoenixf/fundlix/actions/workflows/verify.yml?query=branch%3Amain"><img src="https://github.com/hpoenixf/fundlix/actions/workflows/verify.yml/badge.svg?branch=main" alt="Verify (main)" height="20" /></a>
  <a href="https://github.com/hpoenixf/fundlix/releases/latest"><img src="https://img.shields.io/github/v/release/hpoenixf/fundlix?label=release" alt="Latest release" height="20" /></a>
  <a href="https://github.com/hpoenixf/fundlix/blob/main/LICENSE"><img src="https://img.shields.io/github/license/hpoenixf/fundlix" alt="MIT license" height="20" /></a>
  <br />
  <a href="https://github.com/hpoenixf/fundlix/blob/main/package.json"><img src="https://img.shields.io/badge/TypeScript-ESM-3178C6?logo=typescript&amp;logoColor=white" alt="TypeScript ESM" height="20" /></a>
  <a href="https://github.com/hpoenixf/fundlix/blob/main/package.json"><img src="https://img.shields.io/badge/Node.js-%3E%3D26.8.1%20%3C27-339933?logo=nodedotjs&amp;logoColor=white" alt="Node.js 26.8.1 to 26.x" height="20" /></a>
  <a href="https://github.com/hpoenixf/fundlix/stargazers"><img src="https://img.shields.io/github/stars/hpoenixf/fundlix?style=flat" alt="GitHub stars" height="20" /></a>
</p>

**Fundlix (formerly Open ETF Agent) is a self-hosted research workspace for wealth management and investing, with a standalone Agent CLI.** Follow a question from the source documents to a report you can verify. Start with an ETF comparison, a financial statement check, or the holdings ledger.

**Start with the [technical article series](https://hpoenixf.com/eff-agent-article/en/open-etf-agent)**: [follow one research question through to readback](https://hpoenixf.com/eff-agent-article/en/articles/open-etf-agent-verify-and-reopen-research), or [trace one request through the architecture](https://hpoenixf.com/eff-agent-article/en/articles/017-prompt-to-answer-six-layer-panorama-v3).

| Choose a path | First command | What you'll see |
| --- | --- | --- |
| **[Agent CLI](#quickstart)** | `npm run agent -- --case document-compare` | Compare documents and inspect the report, evidence, and execution trace. No model key needed. |
| **[Try the research workspace](#try-workspace)** | `npm run workspace` or local Compose | Open a browser and try conversations, progress, reports, and sources. Requires PostgreSQL, not a model key. |

Just need a calculation? Run [ETF comparison](engineering/acceptance/ishares-etf-comparison/README.md), [financial statement verification](docs/financial-report.en.md), or the [holdings ledger](docs/portfolio-ledger.md) without starting the workspace.

**What the output looks like.** This is a browser capture of the CLI-generated financial report using synthetic filings. Its evidence links open the source PDF pages in the generated bundle. [Reproduce this report](docs/financial-report.en.md#run-the-offline-example).

![Generated financial report showing comparable periods, links to PDF evidence, and a revenue chart](docs/assets/financial-report-demo.png)

The local workspace does not turn on live providers, public access, or email. The hosted deployment's configuration, private data, and rollout are separate from this repository and its releases.

Self-hosting: [PostgreSQL](docs/hosted-project-postgres.md) · [Guest access](docs/guest-mode.md).

[Brand assets and Xiaoling, the Fundlix mascot](docs/brand.md)

[Releases and module snapshots](#versions) · [Architecture](#architecture) · [Scope and safety](#scope) · [Full documentation](#documentation) · [Contribute](#feedback-and-contributions)

<!-- module-map:start -->
<a id="module-map"></a>
## What is here, and how far does it go?

[![Six layers: inputs, identity/context, execution, tools, delivery and interfaces, with public modules and limits](docs/assets/module-map.svg)](docs/assets/module-map.svg)

[Interactive module map: open articles by card](https://hpoenixf.com/eff-agent-article/en/open-etf-agent#module-map) · [Open full-size module matrix (zoomable)](docs/assets/module-map.svg) · [Per-module text and source index](docs/module-status.md)

GitHub treats embedded SVG as one image, so its cards are not individually clickable here. Each module name below opens its corresponding article.

| Layer | Modules and capabilities → articles |
| --- | --- |
| L1 Inputs & triggers | [CLI](https://hpoenixf.com/eff-agent-article/en/articles/agent-in-15-minutes) · [Research Project](https://hpoenixf.com/eff-agent-article/en/articles/open-etf-agent-research-project-workshop) · [Research Materials](https://hpoenixf.com/eff-agent-article/en/articles/agent-research-assets-identity-version-lifecycle) · [Schedule](https://hpoenixf.com/eff-agent-article/en/articles/agent-autonomous-scheduled-research) · [Daily Research Watch](https://hpoenixf.com/eff-agent-article/en/articles/agent-autonomous-scheduled-research) |
| L2 Identity, session & context | [Session](https://hpoenixf.com/eff-agent-article/en/articles/agent-task-session-run-worker-schedule) · [Conversation](https://hpoenixf.com/eff-agent-article/en/articles/agent-conversation-admission-task-continuation) · [Temporal](https://hpoenixf.com/eff-agent-article/en/articles/agent-temporal-semantics-market-calendar) · [Context](https://hpoenixf.com/eff-agent-article/en/articles/agent-context-governance-actions) · [Compaction](https://hpoenixf.com/eff-agent-article/en/articles/agent-main-run-context-compaction) · [Memory](https://hpoenixf.com/eff-agent-article/en/articles/026-agent-memory-forget-durable-effects) · [Human Interaction](https://hpoenixf.com/eff-agent-article/en/articles/agent-durable-human-interaction-response-adoption) · [Specialist Profile](https://hpoenixf.com/eff-agent-article/en/articles/agent-custom-expert-from-prompt-to-recovery) · [Skill](https://hpoenixf.com/eff-agent-article/en/articles/agent-skill-from-markdown-to-callable-research) |
| L3 Agent decisions & execution | [Worker](https://hpoenixf.com/eff-agent-article/en/articles/open-etf-agent-v010-system-design) · [Admission](https://hpoenixf.com/eff-agent-article/en/articles/agent-provider-admission-capacity-lease) · [Gateway](https://hpoenixf.com/eff-agent-article/en/articles/agent-provider-architecture-and-admission) · [Runtime](https://hpoenixf.com/eff-agent-article/en/articles/etf-agent-model-harness-research-loop) · [Hooks](https://hpoenixf.com/eff-agent-article/en/articles/agent-multi-ecosystem-hook-execution) · [Run Control](https://hpoenixf.com/eff-agent-article/en/articles/agent-veto-authority-and-run-termination) · [Main → Child](https://hpoenixf.com/eff-agent-article/en/articles/agent-subagent-context-specialization) · [Child Lifecycle](https://hpoenixf.com/eff-agent-article/en/articles/agent-subagent-context-specialization) · [Action Confirmation](https://hpoenixf.com/eff-agent-article/en/articles/agent-durable-human-interaction-response-adoption) |
| L4 Tools & domain capabilities | [Tool Host](https://hpoenixf.com/eff-agent-article/en/articles/agent-tool-lifecycle-and-model-input) · [MCP](https://hpoenixf.com/eff-agent-article/en/articles/mcp-host-from-discovery-to-consumption) · [Trusted Plugin](https://hpoenixf.com/eff-agent-article/en/articles/020-agent-extension-host-smartphone) · [Web Acquisition](https://hpoenixf.com/eff-agent-article/en/articles/021-agent-web-research-from-search-to-deep-reading) · [PDF](https://hpoenixf.com/eff-agent-article/en/articles/024-agent-pdf-from-text-to-evidence) · [Result / ResultRef](https://hpoenixf.com/eff-agent-article/en/articles/tool-results-outside-model-context) · [Retrieval](https://hpoenixf.com/eff-agent-article/en/articles/agent-knowledge-retrieval-end-to-end) · [Knowledge](https://hpoenixf.com/eff-agent-article/en/articles/agent-knowledge-retrieval-end-to-end) · [Calculation](https://hpoenixf.com/eff-agent-article/en/articles/open-etf-agent-v010-system-design) · [Child Results](https://hpoenixf.com/eff-agent-article/en/articles/agent-subagent-contribution-evidence) |
| L5 Publication & delivery | [Main → Report](https://hpoenixf.com/eff-agent-article/en/articles/open-etf-agent-v01-first-readable-report) · [Report](https://hpoenixf.com/eff-agent-article/en/articles/open-etf-agent-v01-first-readable-report) · [Financial Report](https://hpoenixf.com/eff-agent-article/en/articles/open-etf-agent-v01-first-readable-report) · [Artifact / Revision](https://hpoenixf.com/eff-agent-article/en/articles/agent-artifact-version-access-sharing) · [Publication](https://hpoenixf.com/eff-agent-article/en/articles/019-agent-answer-publication) · [Report Review](https://hpoenixf.com/eff-agent-article/en/articles/open-etf-agent-report-review-workshop) |
| L6 User interfaces | [Loopback Reader](https://hpoenixf.com/eff-agent-article/en/articles/open-etf-agent-v010-system-design) · [Local Research GUI](https://hpoenixf.com/eff-agent-article/en/articles/agent-conversation-admission-task-continuation) · [Account Site](https://hpoenixf.com/eff-agent-article/en/articles/open-etf-agent-v010-system-design) · [CLI Delivery Eval](https://hpoenixf.com/eff-agent-article/en/articles/open-etf-agent-v01-first-readable-report) · [Portable Report Bundle](https://hpoenixf.com/eff-agent-article/en/articles/open-etf-agent-v01-first-readable-report) · [ETF Snapshot Compare](https://hpoenixf.com/eff-agent-article/en/articles/open-etf-agent-v01-first-readable-report) · [Skill Author Preflight](https://hpoenixf.com/eff-agent-article/en/articles/agent-skill-from-markdown-to-callable-research) · [Self-host Recovery](https://hpoenixf.com/eff-agent-article/en/articles/open-etf-agent-v010-system-design) · [Guest Session](https://hpoenixf.com/eff-agent-article/en/articles/agent-account-identity-private-scope) · [Owner Portfolio](https://hpoenixf.com/eff-agent-article/en/articles/agent-account-identity-private-scope) |

**Current map: v1.3.13** · [Modules, source & evidence](docs/module-status.md) · [Six-layer article (Chinese original)](https://github.com/hpoenixf/eff-agent-article/blob/249f0b866f9446f33b57f186fbc6d35b5d82c119/articles/open-etf-agent-v010-system-design.md)

Article links are reading navigation, not implementation parity or coverage qualification. This maps public implementation, not completion percentages. Live-model evidence qualifies only the paths in [version records](docs/verification/README.md), not financial accuracy, production or browser experience.
<!-- module-map:end -->

<a id="reading"></a>
## Start with a question, not a version number

<details>
<summary>Choose a reading and hands-on path</summary>

| What you want to do | Read / run next |
| --- | --- |
| Understand one Agent workflow | [Agent in fifteen minutes](https://hpoenixf.com/eff-agent-article/en/articles/agent-in-15-minutes) → [Execution identities](https://hpoenixf.com/eff-agent-article/en/articles/agent-task-session-run-worker-schedule) |
| Research your own documents | [Research project workshop](https://hpoenixf.com/eff-agent-article/en/articles/open-etf-agent-research-project-workshop) → [Project CLI](docs/research-project.md) |
| Gather evidence, delegate and review | [Report review workshop](https://hpoenixf.com/eff-agent-article/en/articles/open-etf-agent-report-review-workshop) → [Specialist profiles](docs/v027-specialist-profiles.md) · [Report review](docs/report-review.md) |
| Check what an article actually implements | [Fixed-version coverage](docs/articles-and-code.md) · [All articles](https://hpoenixf.com/eff-agent-article/en/open-etf-agent) |

Articles can describe a broader system than the public module. Coverage records qualify historical fixed versions, not the full capability set of latest main.

</details>

**Recently updated reading**

<!-- Recent reading source: hpoenixf/eff-agent-article@403512e162447baf9c05012dcfe02630da830d51 README.en.md; Chinese-source Git history order, translated editions are not separate entries. -->
[Scheduled Research Beyond a Conversation](https://github.com/hpoenixf/eff-agent-article/blob/403512e162447baf9c05012dcfe02630da830d51/en/articles/agent-autonomous-scheduled-research.md) · [The agent’s answer disappeared. Don’t rerun it yet.](https://github.com/hpoenixf/eff-agent-article/blob/403512e162447baf9c05012dcfe02630da830d51/en/articles/open-etf-agent-missing-answer-replay-workshop.md) · [From two financial filings to a chart someone can recompute](https://github.com/hpoenixf/eff-agent-article/blob/403512e162447baf9c05012dcfe02630da830d51/en/articles/open-etf-agent-recompute-financial-chart-workshop.md)

<a id="quickstart"></a>
## Quickstart

Use **Node.js 26.8.1 or newer within Node 26**, plus npm. The demo runs offline after installation and needs no model key. The [reproducible release build](scripts/deploy/build-open-release.sh) and the optional [pinned web proxy profile](src/web/platform-profile.mts) separately require **26.11.1**. If that profile reports `WEB_PLATFORM_RUNTIME_UNQUALIFIED`, use 26.11.1 for that process.

```sh
# Clone main for current development; use a release tag for a fixed version
git clone https://github.com/hpoenixf/fundlix.git
cd fundlix

npm ci --ignore-scripts --no-audit --no-fund
npm run build
npm run agent -- --case document-compare
```

Contributors can run `npm run typecheck` and `npm test` separately. The build checks and copies native ESM and example data. The comparison keeps all four questions. Each Run creates a separate directory under `runs/` with `report.md`, `manifest.json` and `run.jsonl`. The CLI prints the actual directory. Inspect a Run with `node src/cli.mjs --observe runs/<run-id>`, replacing the placeholder with that ID.

[Try seven more mechanism examples →](docs/module-guide.md#try-seven-more-kinds-of-example)

**What should you inspect?** Open `report.md` in the directory printed by the CLI, then trace sources and execution through `manifest.json` and the observe command. A readable report, a completed task and a correct conclusion are different outcomes.

**Ready to use a real model?** Do not add `--live` to the demo command. Use the [research project entry](docs/research-project.md): first import and submit without model calls, then configure your authorized provider and budget. The [report review entry](docs/report-review.md) also distinguishes fixture lifecycle runs from real model judgment.


[Offline evaluation: run delivery checks and compare baselines from the CLI](docs/evaluation-cli.md)

**Bring your own loop driver.** `npm run --silent agent -- --task "Your question"` emits JSONL model inputs and accepts a proposal per turn on stdin. Use `--fixture-mcp` to expose the local MCP reader. This runs the same validation, tool execution, and finish logic as the fixtures; it doesn't select or pay for a model. [Protocol and a runnable example](docs/agent-cli.md).

Use `npm run agent -- --list` to see the general-purpose cases. For example, `npm run agent -- --case skill-mcp` runs an offline MCP tool interaction. This command does not start a GUI or expose holdings, daily reports, or account management.

**The Agent CLI evolves alongside the workspace.** The first task stays short. As the product adds a mechanism we can demonstrate publicly, the [hands-on guide](docs/module-guide.md) adds or updates a runnable exercise with its command, expected result, and release. Features that require an account, database, or live model say so separately; the first task does not claim to cover them.

<a id="try-workspace"></a>
## Try the research workspace

After installing the dependencies above, [prepare an isolated PostgreSQL database and runtime login](docs/local-gui.md#start).
The standalone Agent CLI does not need a database.

```sh
npm run workspace
```

Open the local address printed by the command and ask about one of the bundled synthetic sources. Follow the research progress, open the report, and follow an evidence link back to the source. The offline workspace does not call a live model, send email, or open a public listener. To research real material, [configure a local model provider and optional tools](docs/local-gui-live.md). This is not a shared hosted demo and does not load private hosted data.

The local [source-bound PDF profile](docs/local-gui-live.md#preview-and-freeze-project-materials) also lets you review and freeze one registered PDF plus one UTF-8 text or CSV file before confirming research. This is not enabled for the default workspace, guests or hosted mounts.

**No local PostgreSQL yet?** In a source checkout, with Docker Engine 28+ and Compose v2 supporting `--wait`, start a disposable copy:

```sh
docker compose up --build --wait
```

Open [http://127.0.0.1:19876](http://127.0.0.1:19876). Compose starts its own PostgreSQL with no published database port; it does not use your existing database, model keys, or email. Run `docker compose down` to stop and keep the trial data, or `docker compose down --volumes` to remove the trial data.

`npm run gui` is an alias with the same PostgreSQL requirement. `npm run demo` remains a source-checkout command.

<a id="versions"></a>
<a id="latest-three-modules"></a>
## Releases and development status

**Three recent GitHub releases**

- **[v1.3.13](https://github.com/hpoenixf/fundlix/releases/tag/v1.3.13) · Workspace recovery, tool controls, and request usage.** Resume only eligible original runs, narrow the tools exposed to a turn, and see provider-reported usage without treating missing receipts as zero.
- **[v1.3.12](https://github.com/hpoenixf/fundlix/releases/tag/v1.3.12) · Runtime and Daily Brief diagnostics.** Keep raw tool inputs and exception text out of diagnostics, and distinguish report and email states without changing dispatch. [Scope and checks](https://github.com/hpoenixf/fundlix/blob/v1.3.12/docs/handoffs/v1.3.12-run-diagnostics.md)
- **[v1.3.11](https://github.com/hpoenixf/fundlix/releases/tag/v1.3.11) · Read-only Owner conversation timeline.** Signed-in owners can page through ordinary turns across conversations in their own Workspace and reopen the original answer without sending another request. [Scope and checks](https://github.com/hpoenixf/fundlix/blob/v1.3.11/docs/handoffs/v1.3.11-owner-timeline.md)

GitHub releases cover the open-source project; hosted environments roll out separately.

[Latest official release](https://github.com/hpoenixf/fundlix/releases/latest) · [All releases](https://github.com/hpoenixf/fundlix/releases) · [Verification records](docs/verification/README.md) · [Version lineage](versions.json) · [Fixed versions and commands](docs/module-guide.md#versions)

<details>
<summary>Earlier versions</summary>

**[v1.3.10](https://github.com/hpoenixf/fundlix/releases/tag/v1.3.10) · Report lifecycle inside Tool Host.** The report tool now owns its internal save and readback logic. Permissions, outputs, and recovery behavior stay the same. [Scope and checks](https://github.com/hpoenixf/fundlix/blob/v1.3.10/docs/handoffs/v1.3.10-report-tool-ownership.md)

**[v1.3.9](https://github.com/hpoenixf/fundlix/releases/tag/v1.3.9) · Saved Research storage failures are retryable.** A temporary read failure now returns an unavailable response instead of saying a saved report is missing. Nearby API routes are left alone. [Scope and checks](https://github.com/hpoenixf/fundlix/blob/v1.3.9/docs/handoffs/v1.3.9-saved-research-read-errors.md)

**[v1.3.8](https://github.com/hpoenixf/fundlix/releases/tag/v1.3.8) · Independent Daily Brief copy.** An opted-in copy can send the saved brief once even if the primary was definitely not dispatched. An unknown primary stays on hold. [Scope and checks](https://github.com/hpoenixf/fundlix/blob/v1.3.8/docs/handoffs/v1.3.8-independent-brief-copy.md)

**[v1.3.7](https://github.com/hpoenixf/fundlix/releases/tag/v1.3.7) · Research evidence and follow-ups.** Compare retained claims without guessing a winner. Track a published source in PostgreSQL with Owner confirmation and a paginated follow-up list. [Scope and checks](https://github.com/hpoenixf/fundlix/blob/v1.3.7/docs/handoffs/v1.3.7-research-evidence-follow-ups.md)

**[v1.3.6](https://github.com/hpoenixf/fundlix/releases/tag/v1.3.6) · Exact read-only report recovery.** Export one explicitly reviewed report; recover the original Markdown and qualifying evidence offline without replay. [Scope and checks](https://github.com/hpoenixf/fundlix/blob/v1.3.6/docs/handoffs/v1.3.6-exact-report-recovery.md)

**[v1.3.5](https://github.com/hpoenixf/fundlix/releases/tag/v1.3.5) · Read-only saved research.** Filter completed reports by title, then open the original report and citations in the authenticated Owner Workspace. [Scope and checks](https://github.com/hpoenixf/fundlix/blob/v1.3.5/docs/handoffs/v1.3.5-read-only-saved-research.md)

**[v1.3.4](https://github.com/hpoenixf/fundlix/releases/tag/v1.3.4) · Workspace material preflight.** Preview and freeze a retained PDF and text/CSV before separately admitting research in the enabled local Owner Workspace. [Scope and checks](https://github.com/hpoenixf/fundlix/blob/v1.3.4/docs/handoffs/v1.3.4-workspace-material-preflight.md)

**[v1.3.3](https://github.com/hpoenixf/fundlix/releases/tag/v1.3.3) · Sanitized acceptance diagnostics.** PDF and Daily Watch acceptance distinguish pre-dispatch refusal from an unknown outcome without logging contents. [Scope and checks](https://github.com/hpoenixf/fundlix/blob/v1.3.3/docs/handoffs/v1.3.3-sanitized-acceptance-diagnostics.md)

**[v1.3.2](https://github.com/hpoenixf/fundlix/releases/tag/v1.3.2) · Explicit first hop for Owner chat.** Optionally start ordinary chat on OpenAI Responses without an outage or replaying unknown outcomes. [Scope and checks](https://github.com/hpoenixf/fundlix/blob/v1.3.2/docs/handoffs/v1.3.2-explicit-owner-chat-route.md)

**[v1.3.1](https://github.com/hpoenixf/fundlix/releases/tag/v1.3.1) · Independent Daily Briefs.** Separate morning and evening evidence windows from their schedules; keep readable sources and exact report readback. [Scope and checks](https://github.com/hpoenixf/fundlix/blob/v1.3.1/docs/handoffs/v1.3.1-independent-daily-briefs.md)

**[v1.3.0](https://github.com/hpoenixf/fundlix/releases/tag/v1.3.0) · Core proof boundaries.** Session retains fenced writes; Runtime verifies original history; Tool Host verifies Child refusal without dispatch. [Scope and checks](https://github.com/hpoenixf/fundlix/blob/v1.3.0/docs/handoffs/v1.3.0-core-owner-boundaries.md)

**[v1.2.10](https://github.com/hpoenixf/fundlix/releases/tag/v1.2.10) · Report ownership and fenced readback.** Report verifies immutable bytes, manifests, and the original receipt; Tool Host retains authorization and replay vetoes. [Scope and checks](https://github.com/hpoenixf/fundlix/blob/v1.2.10/docs/handoffs/v1.2.10-report-owner-readback.md)

**[v1.2.9](https://github.com/hpoenixf/fundlix/releases/tag/v1.2.9) · Runtime and Session publication ownership.** Keep unresolved work from publishing; recover the exact receipt without replay. [Scope and checks](https://github.com/hpoenixf/fundlix/blob/v1.2.9/docs/handoffs/v1.2.9-publication-ownership.md)

**[v1.2.8](https://github.com/hpoenixf/fundlix/releases/tag/v1.2.8) · Daily Brief worker rollback and memory recall resilience.** Keep the original report on rollback without same-day replay; isolate optional memory diagnostics. [Scope and checks](https://github.com/hpoenixf/fundlix/blob/v1.2.8/docs/handoffs/v1.2.8-daily-worker-rollback.md)

**[v1.2.7](https://github.com/hpoenixf/fundlix/releases/tag/v1.2.7) · Authorized Workspace memory recall.** New Owner conversations can use relevant memories when the host enables recall and rechecks authorization. [Scope and checks](https://github.com/hpoenixf/fundlix/blob/v1.2.7/docs/handoffs/v1.2.7-owner-memory-recall.md)

**[v1.2.6](https://github.com/hpoenixf/fundlix/releases/tag/v1.2.6) · Daily Harness and Runtime claim boundaries.** Keep public commands and offer an explicit bounded Daily Brief execution loop. [Scope and checks](https://github.com/hpoenixf/fundlix/blob/v1.2.6/docs/handoffs/v1.2.6-daily-harness-governance.md)

**[v1.2.5](https://github.com/hpoenixf/fundlix/releases/tag/v1.2.5) · Runtime boundaries and Workspace build output.** Explicit Runtime contracts, retired internal aliases, and generated Workspace browser assets. [Scope and checks](https://github.com/hpoenixf/fundlix/blob/v1.2.5/docs/handoffs/v1.2.5-runtime-boundaries.md)

**[v1.2.4](https://github.com/hpoenixf/fundlix/releases/tag/v1.2.4) · One PostgreSQL path for Workspace and schedules.** No SQLite fallback; the standalone Agent CLI remains database-free, with an optional synthetic Workspace trial in Compose. [Scope and checks](https://github.com/hpoenixf/fundlix/blob/v1.2.4/docs/handoffs/v1.2.4-postgres-workspace.md)

**[v1.2.3](https://github.com/hpoenixf/fundlix/releases/tag/v1.2.3) · Daily Watch ownership and TypeScript layout.** Schedule owns the Daily Watch definition and fingerprint; TypeScript implementations move into their owning modules. The Agent CLI and Workspace commands stay the same. [Scope and checks](https://github.com/hpoenixf/fundlix/blob/v1.2.3/docs/handoffs/v1.2.3-daily-watch-boundary.md)

**[v1.2.2](https://github.com/hpoenixf/fundlix/releases/tag/v1.2.2) · Run progress and MCP recovery.** The Workspace and conversation CLI can reopen the original Run after a disconnect. An MCP reconnect refreshes only the affected connection and does not replay uncertain calls. [Scope and checks](https://github.com/hpoenixf/fundlix/blob/v1.2.2/docs/handoffs/v1.2.2-run-recovery.md)

**[v1.2.1](https://github.com/hpoenixf/fundlix/releases/tag/v1.2.1) · Strict TypeScript checks and dependency maintenance.** Restores unused declaration checks in the typed implementations and updates the shared cross-spawn dependency. [Scope and checks](https://github.com/hpoenixf/fundlix/blob/v1.2.1/docs/handoffs/v1.2.1-typescript-checks.md)

**[v1.2.0](https://github.com/hpoenixf/fundlix/releases/tag/v1.2.0) · Workspace evidence and recovery.** Opt in to local text-PDF research with source-page links and to recent-conversation references or homepage recommendations. PostgreSQL Daily Watch and Digest recovery avoids replaying accepted or unknown deliveries. This release does not upgrade hosted environments. [Scope and checks](https://github.com/hpoenixf/fundlix/blob/v1.2.0/docs/handoffs/v1.2.0-workspace-governance.md)

**[v1.1.17](https://github.com/hpoenixf/fundlix/releases/tag/v1.1.17) · Strict TypeScript and native async PostgreSQL.** Typed production paths replace the synchronous PostgreSQL bridge on supported core paths. [Scope and checks](https://github.com/hpoenixf/fundlix/blob/v1.1.17/docs/handoffs/v1.1.17-typescript-postgres.md)

**[v1.1.16](https://github.com/hpoenixf/fundlix/releases/tag/v1.1.16) · Typed research tools and result references.** Research tools, their output contracts, and saved result references gain TypeScript checks. [Scope and checks](https://github.com/hpoenixf/fundlix/blob/v1.1.16/docs/handoffs/v1.1.16-typed-research-contracts.md)

**[v1.1.15](https://github.com/hpoenixf/fundlix/releases/tag/v1.1.15) · Typed Workspace rendering and image export.** Three authoring modules for Markdown, answer-image export, and branding move to TypeScript. Browser-facing JavaScript entrypoints and the offline output stay unchanged. [Scope and checks](https://github.com/hpoenixf/fundlix/blob/v1.1.15/docs/handoffs/v1.1.15-workspace-browser-typescript.md)

**[v1.1.14](https://github.com/hpoenixf/fundlix/releases/tag/v1.1.14) · Start from an unpacked release archive.** Both documented commands, `npm run agent` and `npm run workspace`, work without a source checkout or model key. [Scope and checks](https://github.com/hpoenixf/fundlix/blob/v1.1.14/docs/handoffs/v1.1.14-deployment-entrypoints.md)

**[v1.1.13](https://github.com/hpoenixf/fundlix/releases/tag/v1.1.13) · Native PostgreSQL for the default Owner run.** Supported Owner runs use asynchronous PostgreSQL for publication, clarification, cancellation and readback. The compatibility bridge remains for other paths. [Scope and checks](https://github.com/hpoenixf/fundlix/blob/v1.1.13/docs/handoffs/v1.1.13-native-owner-postgres.md)

**[v1.1.12](https://github.com/hpoenixf/fundlix/releases/tag/v1.1.12) · Typed Runtime context and recovery.** Context projection, compaction checkpoints, working notes, and recovery evidence move to strict TypeScript. Stored formats remain compatible; unknown model calls are not replayed. [Scope and checks](https://github.com/hpoenixf/fundlix/blob/v1.1.12/docs/handoffs/v1.1.12-runtime-typescript.md)

**[v1.1.11](https://github.com/hpoenixf/fundlix/releases/tag/v1.1.11) · Typed runtime recovery contracts.** The checkpoint journal and cancellation projections move to strict TypeScript without changing existing checkpoint formats. Recovery does not replay or charge again for a model call with an unknown outcome. [Scope and checks](https://github.com/hpoenixf/fundlix/blob/v1.1.11/docs/handoffs/v1.1.11-recovery-contracts.md)

**[v1.1.10](https://github.com/hpoenixf/fundlix/releases/tag/v1.1.10) · Long conversation history.** Load 50 turns at a time, keep your place when paging back, and reopen old message links. Follow-ups use bounded history from the same conversation. PostgreSQL needs no local SQLite index or schema migration. This source release does not activate cross-conversation context or upgrade hosted deployments. [Scope and checks](https://github.com/hpoenixf/fundlix/blob/v1.1.10/docs/handoffs/v1.1.10-conversation-paging.md)

**[v1.1.9](https://github.com/hpoenixf/fundlix/releases/tag/v1.1.9) · Durable run finalization and typed run control.** When a native PostgreSQL finish acknowledgement is lost, the runner checks the committed result without repeating the write. Run Control moves to strict TypeScript; the default synchronous PostgreSQL bridge remains. [Scope and checks](https://github.com/hpoenixf/fundlix/blob/v1.1.9/docs/handoffs/v1.1.9-run-finalization.md)

**[v1.1.8](https://github.com/hpoenixf/fundlix/releases/tag/v1.1.8) · PostgreSQL readback and TypeScript core boundaries.** Selected readback and paused-response writes use native PostgreSQL paths. The tool-host and calculation contracts gain TypeScript checks; the synchronous bridge remains. [Scope and checks](https://github.com/hpoenixf/fundlix/blob/v1.1.8/docs/handoffs/v1.1.8-core-boundaries.md)

**[v1.1.7](https://github.com/hpoenixf/fundlix/releases/tag/v1.1.7) · Independent Agent CLI.** Use `npm run agent` for the Agent loop, tools, and local MCP, or `npm run workspace` for the research workspace. [Scope and checks](https://github.com/hpoenixf/fundlix/blob/v1.1.7/docs/handoffs/v1.1.7-agent-cli.md)

**[v1.1.6](https://github.com/hpoenixf/fundlix/releases/tag/v1.1.6) · Owner memory and scheduled tasks.** Add, edit, enable, disable, or delete individual memory entries; manage schedules on a dedicated page. [Scope and checks](docs/handoffs/v1.1.6-owner-workspace.md)

**[v1.1.5](https://github.com/hpoenixf/fundlix/releases/tag/v1.1.5) · Local research workflows.** Use project-local research templates, browse saved research results and run offline portfolio scenarios through the CLI. [Scope and checks](docs/handoffs/v1.1.5-local-research-workflow.md)

**[v1.1.4](https://github.com/hpoenixf/fundlix/releases/tag/v1.1.4) · Runtime and Session governance.** Separated Runtime admission checks from execution and checkpoint validation from serialization.

**[v1.1.3](https://github.com/hpoenixf/fundlix/releases/tag/v1.1.3) · Typed core boundaries and a faster Quickstart.** Strict TypeScript checks selected configuration, Session, Runtime and Research contracts. Start without an API key on Ubuntu or macOS. [Migration scope](docs/handoffs/v1.1.3-typescript-scope.md)

**[v1.1.2](https://github.com/hpoenixf/fundlix/releases/tag/v1.1.2) · PostgreSQL concurrency and recovery.** Made Admission updates asynchronous and kept unrelated conversation history responsive while a dispatch held its lock.

**[v1.1.1](https://github.com/hpoenixf/fundlix/releases/tag/v1.1.1) · Independent Daily Worker.** Run Daily Watch and Digest separately from the Web process so a Web restart need not restart the schedule worker.

**[v1.1.0](https://github.com/hpoenixf/fundlix/releases/tag/v1.1.0) · Reproducible ETF comparisons.** Turned two saved issuer pages into a checked ETF comparison with a source receipt; missing holdings and returns stay missing.

**[v1.0.27](https://github.com/hpoenixf/fundlix/releases/tag/v1.0.27) · Scheduled research with confirmation and recovery.** Confirm a draft before it runs, then read the saved report and its source conversation. [CLI/API guide](docs/schedule-delivery.md) · [Scheduling walkthrough](https://hpoenixf.com/eff-agent-article/en/articles/agent-autonomous-scheduled-research)

**[v1.0.26](https://github.com/hpoenixf/fundlix/releases/tag/v1.0.26) · Versioned local portfolio ledger.** Confirm local snapshots, compare holdings across dates, and run look-through analysis. [Usage guide](docs/portfolio-ledger.md)

**[v1.0.25](https://github.com/hpoenixf/fundlix/releases/tag/v1.0.25) · Reproducible financial reports.** Recalculate metrics from archived evidence, retaining source pages and calculation inputs. [Usage guide](docs/financial-report.en.md)

**[v1.0.24](https://github.com/hpoenixf/fundlix/releases/tag/v1.0.24) · Ordered research delivery and recovery.** Commit sections with evidence and charts, then resume interrupted runs without replaying unknown requests. Enable it per project. [Usage guide](docs/research-recovery.md)

**[v1.0.23](https://github.com/hpoenixf/fundlix/releases/tag/v1.0.23) · Model routing diagnostics.** Distinguish a request that was never sent, a confirmed rejection, and an unknown outcome. The new fallback pilot is off by default. [Design and boundaries](docs/provider-failover-design.md)

**[v1.0.22](https://github.com/hpoenixf/fundlix/releases/tag/v1.0.22) · Offline CLI evaluation replay.** Compare saved answers, charts, citations and tool outcomes without calling a model. [CLI guide](docs/evaluation-cli.md)

**[v1.0.21](https://github.com/hpoenixf/fundlix/releases/tag/v1.0.21) · Web and PDF evidence.** Distinguish a verified original read, a partial read and a link-only result. A failed evidence readback does not hide the saved answer.

**[v1.0.20](https://github.com/hpoenixf/fundlix/releases/tag/v1.0.20) · Versioned local knowledge.** Import, update and remove local materials. Open a PDF search hit at its original page.

**[v1.0.15](https://github.com/hpoenixf/fundlix/releases/tag/v1.0.15) · Owner schedule management.** Read one-time tasks, Daily Watch and digest settings in one view and confirm a one-time draft. [API scope and verification](docs/verification/v115-release-candidate.md).

**[v1.0.14](https://github.com/hpoenixf/fundlix/releases/tag/v1.0.14) · Local portfolio allocation and look-through.** Read a caller-owned JSON for weights and valuation dates, with optional composition disclosure. The preview makes no model calls and uploads no holdings. [Usage and verification](docs/verification/v114-release-candidate.md)

**[v1.0.13](https://github.com/hpoenixf/fundlix/releases/tag/v1.0.13) · ETF snapshot calculations and offline reports.** Export a reproducible self-contained HTML comparison from validated JSON/CSV; the default JSON output is unchanged. Conversation reads reuse request-local history. [Scope and verification](docs/verification/v113-release-candidate.md)

**[v1.0.12](https://github.com/hpoenixf/fundlix/releases/tag/v1.0.12) · Financial chart events and dual axes.** Mark evidenced events at their calendar dates on time-series charts without inventing data points; show series with different units on separate axes. [Scope and verification](docs/verification/v112-release-candidate.md)

**[v0.70.0 · Self-host deployment diagnosis](https://github.com/hpoenixf/fundlix/commit/7b7e3a586c8bae962359654247680a2fe3db3e54).** Separate missing dependencies, runtime version, configuration, directory access and the local listener. [Scope and verification](docs/verification/v070-self-host-diagnostics.md)

**[v0.69.0 · Skill author preflight](https://github.com/hpoenixf/fundlix/commit/1e9f4d300b6dbef5df5ea2262891020acb4bb193).** Validate and preview a Skill, then run a synthetic authoring case. [Scope and verification](docs/verification/v069-skill-author-preflight.md)

**[v0.68.0 · ETF snapshot comparison](https://github.com/hpoenixf/fundlix/commit/0d46ab558e64328cc860319e8bc2b995ae5ea4e8).** Recompute fees, holdings and sector overlap, and same-basis returns from local snapshots. [Scope and verification](docs/verification/v068-etf-snapshot-comparison.md)

**[v0.67.0 · Offline research report bundle](https://github.com/hpoenixf/fundlix/commit/3e3fa36832f721957c811f111f87d1b50d2918f7).** Copy a published report, keep public locations, and verify every file offline. [Scope and verification](docs/verification/v067-offline-report-bundle.md)

**[v0.51.0 · Offline delivery evaluation](https://github.com/hpoenixf/fundlix/commit/599c512e5220a7d474ad1a021faa87897157ff36).** Four synthetic cases verify report and source readback over HTTP and correlate each case with its local runtime timeline. No model calls or GUI changes. [Scope and verification](docs/verification/v051-offline-delivery-evaluation.md)

**[v0.50.0 · Daily Brief and complete scheduled email](https://github.com/hpoenixf/fundlix/releases/tag/v0.50.0).** Daily watches use Beijing-local news windows. The owner can choose a complete daily digest or two separate full-report watch emails after consent, without rerunning research. Email is off by default. [Scope and verification](docs/verification/v050-daily-brief-and-complete-email.md)

**[v0.49.0 · Research runtime reliability](https://github.com/hpoenixf/fundlix/releases/tag/v0.49.0).** Deep research can keep a run-scoped working brief. Proved local URL refusals and settled optional page timeouts need not erase the research. An admissible URL still has to pass the original checks. Owner telemetry is optional and off by default. [Scope and verification](docs/verification/v049-research-runtime-reliability.md)

**[v0.48.0 · Verified web sources for saved answers](https://github.com/hpoenixf/fundlix/releases/tag/v0.48.0).** Reopen the original webpage links and verified retained excerpts for the exact saved answer. Missing or unverified sources are omitted without changing the saved answer. Isolated browser staging verified readback after refresh without a new model request. [Scope and verification](docs/verification/v048-verified-web-sources.md)

**[v0.46.1 · Compact research workbench](https://github.com/hpoenixf/fundlix/releases/tag/v0.46.1).** The bottom composer stays in view, History and Sources fold independently, and Daily Watch opens from a capsule. Stop shares the Send slot. Staging covered desktop and narrow viewports, without a new paid cohort. [Scope and verification](docs/verification/v0461-compact-workbench.md)

**[v0.46.0 · Deep research evidence milestones](https://github.com/hpoenixf/fundlix/releases/tag/v0.46.0).** Deep research distinguishes original entries actually read, checks that returned no readable source, and an answer saved and read back. In isolated staging, all ten fixed tasks completed and their exact answers read back. The browser check covered one explicit Deep turn. This does not verify the conclusions or change hosted production. [Scope and verification](docs/verification/v046-deep-evidence-milestones.md) · [PR #26](https://github.com/hpoenixf/fundlix/pull/26)

**[v0.45.0 · Research modes and a compact composer](https://github.com/hpoenixf/fundlix/releases/tag/v0.45.0).** Choose Auto, Standard or Deep in the composer, or select the Financial Chart Skill explicitly. Thinking effort is a separate preview for the explicitly enabled OpenCode Go GLM-5.3-Flash route; Default sends no override. In the fixed isolated-staging cohort, Runtime delivery and History readback passed 10/10; the stricter release checks passed 9/10. Hosted production was not changed. [Scope and verification](docs/verification/v045-research-intent.md)

**[v0.44.0 · Research workspace GUI](https://github.com/hpoenixf/fundlix/releases/tag/v0.44.0).** Saved reports render as Markdown. The Financial Chart Skill uses verified evidence from the same Run and preserves missing observations. Default local startup stays offline. Isolated staging covered desktop and a narrow viewport, not browser PDF or a physical phone; hosted production was unchanged. [Scope and verification](docs/verification/v044-gui-candidate.md)

**[v0.43.0 · Isolated account workspace](https://github.com/hpoenixf/fundlix/releases/tag/v0.43.0).** Opt in to invitation-only sign-in with a separate Project for each account. Default startup remains offline. The installer was verified in isolation; public TLS and live data migration were not qualified. [Setup and scope](docs/verification/v043-account-site.md)

**[v0.42.0 · Daily research and an optional owner digest](https://github.com/hpoenixf/fundlix/releases/tag/v0.42.0).** Track an unchanged question against the last verified answer. A changed question starts a new baseline. Delivery remains opt-in; external email was not qualified. [Usage](docs/local-gui-daily-watch.md) · [Runtime verification](docs/verification/v042-runtime-qualification.md)

**[v0.41.0 · Owner research workspace](https://github.com/hpoenixf/fundlix/releases/tag/v0.41.0).** Bounded follow-ups, observable research progress, and opt-in public research tools. Default startup remains offline. Per-question text PDF support is implemented, but browser PDF acceptance was deferred. [Owner setup](docs/local-gui-live.md) · [Scope and verification](docs/verification/v041-release-candidate.md)

**[v0.39.0 · Local research GUI preview](https://github.com/hpoenixf/fundlix/releases/tag/v0.39.0).** Open the browser workspace with `npm run gui -- --project ./test-output/local-gui`. The workspace uses two bundled synthetic ETF sources and saves conversations, reports and citations locally. [Setup and scope](docs/local-gui.md) · [Verification](docs/verification/v039-release.md)

**[v0.38.0 · Wind ETF daily closes](https://github.com/hpoenixf/fundlix/releases/tag/v0.38.0):** Opt in to fetch unadjusted daily exchange closes for one ETF. Default research does not contact Wind. [Usage](docs/wind-fund-mcp.md) · [Evidence and limits](docs/verification/v038-release.md).

**[v0.37.0 · Main context compaction](https://github.com/hpoenixf/fundlix/releases/tag/v0.37.0):** Check pressure on the full Gateway request; skip ineffective repeats and reserve the final model slot for delivery. [Usage](docs/project-context.md) · [Evidence and limits](docs/verification/v037-release.md).

**[v0.36.1 maintenance](https://github.com/hpoenixf/fundlix/releases/tag/v0.36.1).** Main compaction excludes settled tool groups that contain typed Project Memory from new and reused summaries. The original typed data still passes through the existing pre-dispatch checks. [Verification and limits](docs/verification/v0361-maintenance.md)

**[v0.36.0 · Project Memory lifecycle](https://github.com/hpoenixf/fundlix/releases/tag/v0.36.0):** Pin, pause, restore or forget project Memory explicitly. A task can select exact revisions or opt out, and queued typed Memory is rechecked before dispatch. The frozen synthetic live cohort passed 10/10. [Evidence and limits](docs/verification/v036-release.md).

**[v0.35.0 · Native PDF table evidence](https://github.com/hpoenixf/fundlix/releases/tag/v0.35.0):** Cite exact row and column cells from supported native PDF tables and read back the original page from a saved report. Ambiguous layouts retain plain text without guessing cells. The frozen live cohort passed 10/10. [Evidence and limits](docs/verification/v035-release.md).

**[v0.34.0 · A14 context projection](https://github.com/hpoenixf/fundlix/releases/tag/v0.34.0):** An opt-in working-set policy projects eligible older tool results to references while preserving authorized original rereads. The original independently reviewed cohort remains 9/10; targeted Q09 and projection checks do not revise it. [Usage](docs/context-fitting.md) · [Evidence and limits](docs/verification/v034-release.md).

**[v0.33.0 · Material lifecycle](https://github.com/hpoenixf/fundlix/releases/tag/v0.33.0):** A17 adds project-local versioned materials, idempotent import, replacement, removal and explicit recovery; admitted tasks retain exact source snapshots. The first live cohort remains 8/10; the prospective cohort is operator-reviewed 9/10, not independent content acceptance. Two requests retain unknown billing. [Evidence and limits](docs/verification/v033-release.md).

**[v0.32.0 · Local dynamic Knowledge](https://github.com/hpoenixf/fundlix/releases/tag/v0.32.0):** Knowledge now supports explicit local E5 dynamic queries, atomic query/operation budgets and durable recovery without re-encoding uncertain work. The fixed DeepSeek 4.1 Flash cohort passed 10/10 Runtime/delivery and 10/10 strict original-source review; an earlier 8/10 content batch is retained. Candidate retrieval, sufficient evidence and final answers remain separate. [Dynamic Knowledge guide](docs/dynamic-knowledge.md) · [Qualification, costs and limits](docs/verification/v032-release-readiness.md).

**[v0.31.0 · Local Knowledge](https://github.com/hpoenixf/fundlix/releases/tag/v0.31.0)** adds selected text import, BM25 free queries and original source readback. The independently frozen live-model cohort completed 9/10 Runtime workflows; model instruction and prose quality remain separate. [Evidence and limits](docs/verification/v031-release.md).

</details>

<a id="architecture"></a>
## Architecture: follow one execution path

![Question, research, delivery: from synthetic sources to report readback](docs/assets/report-path.svg)

<details>
<summary>Text execution path</summary>

```text
Question → Runtime ⇄ Gateway
              │ Context: the next bounded input
              ▼
           Tool Host → read / calculate / save
              ├─ ResultStore: original sources and exact references
              └─ Artifact / Revision: report, files and receipts
                       └─ Reader: reopen the delivered bytes
```

</details>

The model proposes; code checks authority and executes. Session, Publication and the single-Run Worker extend this path rather than adding a second executor. Original sources, working notes and explicitly authorized Memory remain separate.

[Owner responsibilities and limitations](docs/module-guide.md#architecture) · [Design evolution](docs/evolution/evidence-index.md)

<a id="scope"></a>
## Scope and safety

- **Pick the right mode:** the default demo is a local fixture. Live research and self-hosted components are opt-in. The project does not execute trades; verify outputs against their sources before relying on them.
- **Read the qualification literally:** `completed` means execution finished; model quality remains unreviewed. Offline tests and CI are not production, security, financial-semantic or live-recovery certification.
- **Keep authority explicit:** trusted Plugins run local JavaScript and are not sandboxed. The PDF parser is not a hostile-file security sandbox; supported native PDF text and tables can be extracted; this does not promise general OCR, arbitrary visual layouts, or active content processing.
- **Respect original identity and effects:** unknown dispatched requests are not automatically retried; host stop is not user cancellation. SQLite fencing does not provide general external exactly-once effects. [Finish or isolate incompatible active Runs before upgrade](docs/upgrade-guide.md).

<a id="live-evidence"></a>
**Qualification is separate from demos:** consult the [verification index](docs/verification/README.md) for what was tested on each fixed build. Neither a completed run nor a passing fixture establishes financial accuracy or production readiness.

<a id="live-entry"></a>
**Choose the right execution entry:** the demo CLI rejects `--live`; the project CLI can use an explicitly authorized provider. The [separate validation runner](docs/live-validation.md) is for fixed-input verification, not the default product entry. Other operators' keys, data and cost authorization are not inherited.

<a id="documentation"></a>
## Go deeper

- [Full module commands and version history](docs/module-guide.md)
- [Verification evidence index](docs/verification/README.md)
- [Article-to-code mapping](docs/articles-and-code.md)

<a id="roadmap"></a>
[Roadmap](docs/plan/v1-to-v2.md) for planned work; use [releases and module snapshots](#versions) to confirm what has shipped.

<p align="center">
  <a href="https://hub.xerj.org/contributors/hpoenixf"><img src="https://hub.xerj.org/contributors/hpoenixf/badge.svg" alt="XERJ contributor badge" height="20" /></a><br />
  <small>The v0.9 standalone CLI Worker implementation was selected for <a href="https://hub.xerj.org/corpus/hpoenixf--open-etf-agent">XERJ Corpus Hub</a>.</small>
</p>

## Author

**By hpoenixf: 10 years of software development experience, including 5 years building financial business systems.** A frontend-leaning full-stack developer focused on Agent engineering, connecting system design with runnable implementations and verification evidence. [Personal blog](https://hpoenixf.com/) · [Engineering articles](https://hpoenixf.com/eff-agent-article/en/)

## License

Original code and accompanying original documentation are [MIT](LICENSE), Copyright © 2026 Huang Pengfei. Third-party dependencies, the accompanying Evidence Kit and NOTICE retain their own licenses and attribution. This license does not cover external private source, manuscripts or other outside content. `private: true` prevents accidental npm publication; it does not restrict MIT rights.

### Feedback and contributions

[Repository layout and checks](CONTRIBUTING.md).

See the [repository maintenance acceptance requirements](docs/verification/README.md#repository-maintenance).

Open an [issue](https://github.com/hpoenixf/fundlix/issues) with the **stage/commit, Node version, minimal reproduction, expected behavior and actual result**. Do not include keys, private material, databases, real holdings or unsanitized logs. For improvements, explain the concrete problem and how the change can be verified.

<details>
<summary>Older section bookmarks (expand)</summary>

## Moved section links

Existing bookmarks continue to resolve; each link opens its corresponding guide section.

<a id="what-you-can-inspect"></a>
[What you can inspect](docs/module-guide.md#what-you-can-inspect)

<a id="v013--one-durable-ordinary-reply"></a>
[v0.13 · One durable ordinary reply](docs/module-guide.md#v013--one-durable-ordinary-reply)

<a id="v012--fixed-task-time"></a>
[v0.12 · Fixed task time](docs/module-guide.md#v012--fixed-task-time)

<a id="v011-one-local-pdf-one-physical-page-original-bytes-retained"></a>
[v0.11: one local PDF, one physical page, original bytes retained](docs/module-guide.md#v011-one-local-pdf-one-physical-page-original-bytes-retained)

<a id="v010-one-source-selection-one-result-one-report-and-csv"></a>
[v0.10: one source selection, one result, one report and CSV](docs/module-guide.md#v010-one-source-selection-one-result-one-report-and-csv)

<a id="v09-another-process-continues-the-original-run"></a>
[v0.9: another process continues the original Run](docs/module-guide.md#v09-another-process-continues-the-original-run)

<a id="v06-read-download-and-verify-over-real-http"></a>
[v0.6: read, download and verify over real HTTP](docs/module-guide.md#v06-read-download-and-verify-over-real-http)

<a id="v07-trusted-contributions-and-same-run-continuation"></a>
[v0.7: trusted contributions and same-Run continuation](docs/module-guide.md#v07-trusted-contributions-and-same-run-continuation)

<a id="v08-commit-and-read-back-one-answer-block"></a>
[v0.8: commit and read back one answer block](docs/module-guide.md#v08-commit-and-read-back-one-answer-block)

<a id="version-history-ten-fixed-snapshots"></a>
[Complete version history](docs/module-guide.md#versions)

<a id="architecture-keep-responsibilities-visible"></a>
[Architecture: keep responsibilities visible](docs/module-guide.md#architecture-keep-responsibilities-visible)

<a id="evidence-and-its-limits"></a>
[Evidence and its limits](docs/module-guide.md#evidence-and-its-limits)

<a id="real-calls-16-http-requests-not-16-capability-certifications"></a>
[Real calls: 16 HTTP requests, not 16 capability certifications](docs/module-guide.md#real-calls-16-http-requests-not-16-capability-certifications)

<a id="restricted-live-runner-separate-from-the-demo-cli"></a>
[Restricted live runner: separate from the demo CLI](docs/module-guide.md#restricted-live-runner-separate-from-the-demo-cli)

<a id="articles-and-code"></a>
[Articles and code](docs/module-guide.md#articles-and-code)

<a id="roadmap-planned-is-not-shipped"></a>
[Roadmap: planned is not shipped](docs/module-guide.md#roadmap-planned-is-not-shipped)

[Historical English overview](docs/module-guide.md#english)

</details>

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

**Fundlix is a self-hosted workspace for wealth management and investment research.** Follow a citation back to its source, then reopen the original report without running the research again. Formerly Open ETF Agent.

**Start with your question.** [Try the no-key workspace](#try-workspace) or [run the offline CLI](#quickstart).

<a id="fundlix-ecosystem"></a>
## The Fundlix ecosystem

| Project | What it does | Where to start |
| --- | --- | --- |
| **Fundlix** | Runs the research, shows the sources, and lets you reopen the original report. | [Try the workspace](#try-workspace) · [Offline CLI](#quickstart) |
| **[Fundlix Data](https://github.com/hpoenixf/fundlix-data)** | Reads financial data with its source, observation date, and units. Compare observations without hiding missing values or disagreements. | [Data quickstart](https://github.com/hpoenixf/fundlix-data#fundlix-data) · [Connect a source](https://github.com/hpoenixf/fundlix-data/blob/main/CONNECT.md) |
| **[Fundlix Eval](https://github.com/hpoenixf/fundlix-eval)** | Scores saved answers against explicit rules and compares runs without asking the agent the same question again. | [Offline demo](https://github.com/hpoenixf/fundlix-eval#install-from-npm) · [Model and workflow comparisons](https://github.com/hpoenixf/fundlix-eval/blob/main/docs/studies.md) |

**How they fit:** Data supplies observations, Fundlix produces a report, and Eval checks the saved answer. Data and Eval are also available separately on npm. Their offline examples use no API keys; live sources and optional model judging have their own setup.

[Product guide](https://hpoenixf.com/fundlix/) · [No setup: verify one IVV disclosure](https://hpoenixf.com/fundlix/try/#ivv-disclosure) · [Latest release](https://github.com/hpoenixf/fundlix/releases/latest) · [Module map](#module-map)

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/fundlix-report-preview.png" />
  <img src="docs/assets/fundlix-report-readback.gif" alt="Three steps: open a synthetic financial report, inspect the cited PDF page, and reopen the same report" width="900" />
</picture>

<a id="quickstart"></a>
## Quickstart

For the offline CLI, use **Node.js 22.23.2+ within Node 22** or **24.12.0+ within Node 24** (both verified on Linux), or **26.15.1+ within Node 26**, plus npm. The demo needs no model key after installation. The Node 22 and 24 lanes are for offline CLI only. Use patched Node 26 for self-hosting, account setup, and other non-CLI paths; the [reproducible release build](scripts/deploy/build-open-release.sh) and optional [pinned web proxy profile](src/web/platform-profile.mts) are pinned to **26.15.1**.

POSIX shell:

```sh
# Clone main for current development; use a release tag for a fixed version
git clone https://github.com/hpoenixf/fundlix.git
cd fundlix
npm ci --ignore-scripts --no-audit --no-fund
npm run build
npm run agent -- --case document-compare
```

The current `main` branch includes Fundlix Data. Run `npm run data` for an offline ETF example, or [connect your own source](docs/fund-data.md). If you checked out `v1.4.2`, [install Data separately](https://github.com/hpoenixf/fundlix-data#fundlix-data). To score an answer you have already saved, [install Fundlix Eval separately](https://github.com/hpoenixf/fundlix-eval#install-from-npm).

The [synthetic report](docs/financial-report.en.md#run-the-offline-example) links back to the original sample PDF pages.

<a id="try-workspace"></a>
## Try the research workspace

From the checkout, run `docker compose up --build --wait` and open the [local workspace](http://127.0.0.1:19876). Requires Docker Engine 28+ and Compose v2 with `--wait`. Its own PostgreSQL has no published database port. The sample uses no live model, email or real account data; it is not a shared hosted demo.

Without Docker, [prepare PostgreSQL](docs/local-gui.md#start), then run `npm run workspace`. To research your own material, [configure an authorized model and tools](docs/local-gui-live.md); don't add `--live` to the offline example.

[Try seven more mechanism examples →](docs/module-guide.md#try-seven-more-kinds-of-example)

<a id="reading"></a>
## Start with a question, not a version number

<!-- Recent reading source: hpoenixf/eff-agent-article@403512e162447baf9c05012dcfe02630da830d51 README.en.md; Chinese-source Git history order, translated editions are not separate entries. -->
[Scheduled Research Beyond a Conversation](https://github.com/hpoenixf/eff-agent-article/blob/403512e162447baf9c05012dcfe02630da830d51/en/articles/agent-autonomous-scheduled-research.md) · [The agent’s answer disappeared. Don’t rerun it yet.](https://github.com/hpoenixf/eff-agent-article/blob/403512e162447baf9c05012dcfe02630da830d51/en/articles/open-etf-agent-missing-answer-replay-workshop.md) · [From two financial filings to a chart someone can recompute](https://github.com/hpoenixf/eff-agent-article/blob/403512e162447baf9c05012dcfe02630da830d51/en/articles/open-etf-agent-recompute-financial-chart-workshop.md)

<!-- module-map:start -->
<a id="module-map"></a>
## What is here, and how far does it go?

**Reviewed version: v1.4.2** · [Modules, source & evidence](docs/module-status.md) · [Interactive map](https://hpoenixf.com/eff-agent-article/en/open-etf-agent#module-map) · [Full matrix](docs/assets/module-map.svg) · [Six-layer article](https://github.com/hpoenixf/eff-agent-article/blob/249f0b866f9446f33b57f186fbc6d35b5d82c119/articles/open-etf-agent-v010-system-design.md) · [Version evidence](docs/verification/README.md)

These six layers map the public implementation, not a completion percentage.
<!-- module-map:end -->

<a id="versions"></a>
<a id="latest-three-modules"></a>
## Releases and development status

**Three recent GitHub releases**

- **[v1.4.2](https://github.com/hpoenixf/fundlix/releases/tag/v1.4.2) · Original answers and release checks.** Freeze the next ten checks and score saved CLI originals without resending. [Scope and verification](docs/handoffs/v1.4.2-release-preflight.md)
- **[v1.4.1](https://github.com/hpoenixf/fundlix/releases/tag/v1.4.1) · Astra CLI and offline Eval.** Opt into source-free GPT-6.3 Astra runs and score saved answers offline. [Scope and verification](docs/handoffs/v1.4.1-astra-cli-eval.md)
- **[v1.4.0](https://github.com/hpoenixf/fundlix/releases/tag/v1.4.0) · Research CLI diagnostics and offline Eval.** Inspect what direct Responses reported about token usage without altering the saved answer or guessing missing values. [Score saved CLI answers offline](https://github.com/hpoenixf/fundlix-eval/tree/835f25606173fb33803b2909d09a762d53244f2b). [Scope and verification](docs/handoffs/v1.4.0-cli-usage-diagnostics.md)

GitHub releases cover the open-source project; hosted environments roll out separately.

[Latest official release](https://github.com/hpoenixf/fundlix/releases/latest) · [All releases](https://github.com/hpoenixf/fundlix/releases) · [Verification records](docs/verification/README.md) · [Version lineage](versions.json) · [Fixed versions and commands](docs/module-guide.md#versions)

[Earlier releases and full original README (fixed commit)](https://github.com/hpoenixf/fundlix/blob/13801118fb18ee856aadeb7d6e488574910f200f/README.md#versions)

<a id="architecture"></a>
## Architecture: follow one execution path

Request → authority and context → execution → original evidence → save → reopen or deliver. [Execution path and exercises](docs/module-guide.md).

<a id="scope"></a>
## Scope and safety

No trade execution. Verify findings against original sources. Trusted plugins run local JavaScript without a sandbox; the PDF reader is not OCR or a hostile-file sandbox. Unknown dispatched requests are not automatically retried; stopping a host does not cancel a user task. [Before upgrading](docs/upgrade-guide.md), resolve or isolate incompatible active runs.

<a id="live-evidence"></a>
[Verification records](docs/verification/README.md) specify what each build tested. Completion does not establish financial accuracy or production readiness.

<a id="live-entry"></a>
Choose the [offline demo or real Research CLI](docs/research-cli-start.md). Real questions use your authorized provider and never fall back to a fixture.

<a id="documentation"></a>
## Go deeper

- [Full module commands and version history](docs/module-guide.md)
- [Verification evidence index](docs/verification/README.md)
- [Article-to-code mapping](docs/articles-and-code.md)

<a id="roadmap"></a>
[Roadmap](docs/plan/v1-to-v2.md) for planned work; use [releases and module snapshots](#versions) to confirm what has shipped.

## Author

**By hpoenixf: 10 years of software development experience, including 5 years building financial business systems.** Agent engineering, runnable examples and verification evidence. [Personal blog](https://hpoenixf.com/) · [Engineering articles](https://hpoenixf.com/eff-agent-article/en/)

## License

Original code and accompanying original documentation are [MIT](LICENSE), Copyright © 2026 Huang Pengfei. Third-party dependencies, the accompanying Evidence Kit and NOTICE retain their own licenses and attribution. This license does not cover external private source, manuscripts or other outside content. `private: true` prevents accidental npm publication; it does not restrict MIT rights.

### Feedback and contributions

1. **Starter issue:** check for an assignee or linked PR, then comment `/claim` and wait for confirmation. Hold one active claim at a time.
2. **Other work:** open a PR directly; no claim is required. Use the GitHub issue number (`#123` = `FLX-123`). Use `Refs #123` for a partial change and `Closes #123` only when the default-branch merge completes the issue.
3. **For review:** include the verification command, its result, and what you did not test. AI-assisted contributions are welcome under the same review standards.

[Contributor quick reference](docs/contributor-checklist.md#checklist-en) · [Repository layout and checks](CONTRIBUTING.md).

[Maintenance checks](docs/verification/README.md#repository-maintenance).

Open an [issue](https://github.com/hpoenixf/fundlix/issues) with the **stage/commit, Node version, minimal reproduction, expected behavior and actual result**. Do not include keys, private material, databases, real holdings or unsanitized logs.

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

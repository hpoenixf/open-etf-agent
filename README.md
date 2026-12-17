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

- **Try the product.** [Open the local research workspace](#try-workspace). Docker Compose starts the app and PostgreSQL together; the bundled example needs no model key.
- **Learn how the Agent works.** [Run the offline CLI example](#quickstart). No database or model key needed. Inspect the resulting report, evidence manifest, and execution trace, or read [how the workspace saves and reopens a report](https://hpoenixf.com/eff-agent-article/en/articles/open-etf-agent-verify-and-reopen-research).

[Product guide and trial](https://hpoenixf.com/fundlix/) · [Latest release](https://github.com/hpoenixf/fundlix/releases/latest) · [Architecture and runnable modules](#module-map) · [Full documentation](#documentation) · [Contribute](#feedback-and-contributions)

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/fundlix-report-preview.png" />
  <img src="docs/assets/fundlix-report-readback.gif" alt="Three steps: open a synthetic financial report, inspect the cited PDF page, and reopen the same report" width="900" />
</picture>

<a id="quickstart"></a>
## Quickstart

For the offline CLI, use **Node.js 22.23.2+ within Node 22** or **24.12.0+ within Node 24** (both verified on Linux), or **26.8.1+ within Node 26**, plus npm. The demo needs no model key after installation. Keep Node 26 for self-hosting, account setup, and other non-CLI paths; the [reproducible release build](scripts/deploy/build-open-release.sh) and optional [pinned web proxy profile](src/web/platform-profile.mts) still require **26.11.1**.

POSIX shell:

```sh
# Clone main for current development; use a release tag for a fixed version
git clone https://github.com/hpoenixf/fundlix.git
cd fundlix
npm ci --ignore-scripts --no-audit --no-fund
npm run build
npm run agent -- --case document-compare
```

**What you can verify.** This replay uses an HTML report generated from synthetic filings. In the report itself, its citations open the original PDF pages included in the bundle. [Reproduce the financial report](docs/financial-report.en.md#run-the-offline-example).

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

**Reviewed version: v1.3.13** · [Modules, source & evidence](docs/module-status.md) · [Interactive map](https://hpoenixf.com/eff-agent-article/en/open-etf-agent#module-map) · [Full matrix](docs/assets/module-map.svg) · [Six-layer article](https://github.com/hpoenixf/eff-agent-article/blob/249f0b866f9446f33b57f186fbc6d35b5d82c119/articles/open-etf-agent-v010-system-design.md) · [Version evidence](docs/verification/README.md)

These six layers map the public implementation, not a completion percentage.
<!-- module-map:end -->

<a id="versions"></a>
<a id="latest-three-modules"></a>
## Releases and development status

**Three recent GitHub releases**

- **[v1.3.13](https://github.com/hpoenixf/fundlix/releases/tag/v1.3.13) · Workspace recovery, tool controls, and request usage.** Resume only eligible original runs, narrow the tools exposed to a turn, and see provider-reported usage without treating missing receipts as zero.
- **[v1.3.12](https://github.com/hpoenixf/fundlix/releases/tag/v1.3.12) · Runtime and Daily Brief diagnostics.** Keep raw tool inputs and exception text out of diagnostics, and distinguish report and email states without changing dispatch. [Scope and checks](https://github.com/hpoenixf/fundlix/blob/v1.3.12/docs/handoffs/v1.3.12-run-diagnostics.md)
- **[v1.3.11](https://github.com/hpoenixf/fundlix/releases/tag/v1.3.11) · Read-only Owner conversation timeline.** Signed-in owners can page through ordinary turns across conversations in their own Workspace and reopen the original answer without sending another request. [Scope and checks](https://github.com/hpoenixf/fundlix/blob/v1.3.11/docs/handoffs/v1.3.11-owner-timeline.md)

GitHub releases cover the open-source project; hosted environments roll out separately.

[Latest official release](https://github.com/hpoenixf/fundlix/releases/latest) · [All releases](https://github.com/hpoenixf/fundlix/releases) · [Verification records](docs/verification/README.md) · [Version lineage](versions.json) · [Fixed versions and commands](docs/module-guide.md#versions)

[Earlier releases and full original README (fixed commit)](https://github.com/hpoenixf/fundlix/blob/13801118fb18ee856aadeb7d6e488574910f200f/README.md#versions)

<a id="architecture"></a>
## Architecture: follow one execution path

Request → authority and context → execution → original evidence → save → reopen or deliver. [Execution path and exercises](docs/module-guide.md).

<a id="scope"></a>
## Scope and safety

The offline demo is a fixture; live research and self-hosting are opt-in. Fundlix does not execute trades. Verify findings against original sources. Trusted plugins run local JavaScript without a sandbox; the PDF reader is not OCR or a hostile-file sandbox. Unknown dispatched requests are not automatically retried; stopping a host does not cancel a user task. [Before upgrading](docs/upgrade-guide.md), resolve or isolate incompatible active runs.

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

## Author

**By hpoenixf: 10 years of software development experience, including 5 years building financial business systems.** Agent engineering, runnable examples and verification evidence. [Personal blog](https://hpoenixf.com/) · [Engineering articles](https://hpoenixf.com/eff-agent-article/en/)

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

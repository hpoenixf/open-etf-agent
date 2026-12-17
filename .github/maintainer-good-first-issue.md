# Starter issue template / 新人任务发布模板

Paste the task type and appropriate Claiming block at the **top** of each new issue, above the task description. For easy or intermediate docs/format/test/validator work use **AI-friendly maintenance / 欢迎 AI 辅助的维护任务**. For a real feature use **Build / 实际功能**; it is open to everyone and may carry the existing `enhancement` label. The classification is about work, not contributors. Replace every placeholder before publishing. This is a maintainer template, not a form for outside reporters.

## Easy and intermediate

> **Claiming / 认领**: First-time Fundlix contributors only until **`YYYY-MM-DD HH:mm Asia/Shanghai (UTC+08:00)`**. A first-time contributor has no PR previously merged into Fundlix. If this issue is still unclaimed at the deadline, anyone may claim it. Comment before working and wait for a maintainer to confirm; one active claim per person.
>
> **新人优先**：以上北京时间前优先从未在 Fundlix 合过 PR 的贡献者。到期仍无人认领才对所有人开放。请先留言，等维护者确认；每人同时一项。

Use the planned issue publication time plus 48 hours for the timestamp. Apply `good first issue` and, when available, `first-time-priority`. The timestamp in the issue controls eligibility; the label is a visible cue, not an access control. Remove the priority label when the deadline passes. Do not cancel a confirmed claim just because the deadline passed.

## Build / actual feature

> **Claiming / 认领**: Open to everyone from publication. Comment before working and wait for a maintainer to confirm; one active claim per person.
>
> **功能题**：从发布起对所有人开放，请先留言并等维护者确认；每人同时一项。

## Track the claim

When a maintainer confirms a claim, record its confirmation time in the issue and track the 72-hour deadline. A linked open PR keeps the claim active; substantive visible progress renews it. If neither is present at expiry, release the claim without closing an issue or rejecting a PR. Do not start a second claim while an existing confirmed claim is active. A comment like `/claim` is a request, not automatic assignment.

## Below the block

- State one observable gap, scope and excluded work.
- Provide a reproducible acceptance command, expected result and useful failure case, without credentials, paid models, production or private data.
- Put the PR checklist in the issue: link and scope, the exact test command and result, one negative case when relevant, applicable formatting/lint/CI, and anything not exercised. Never ask anyone to paste private data or a credential.
- Use confirmed claims and public merged-PR history to decide eligibility, not guesses about how a contributor wrote the code. Do not apply the policy to older issues or automatically reject a submitted PR.

## Upstream practices we borrow

- [Apache Kafka contributor guide](https://kafka.apache.org/contributing/): make ownership visible before implementation, and connect the PR and its verification to the issue. Fundlix does this in GitHub rather than adding Jira or a separate review system.
- [Kubernetes: help wanted and good first issue](https://www.kubernetes.dev/docs/guide/help-wanted/): make a first task bounded and ready to test; give returning contributors a route into useful open feature work. Fundlix keeps both routes in one queue with an explicit task-type line.
- [Rust Reference contributor workflow](https://rust-lang.github.io/reference/dev-guide/process/index.html): a short claim comment makes intent visible. Fundlix treats `/claim` as a request pending maintainer confirmation rather than enabling an unrestricted self-assignment bot.

The 48-hour priority window, 72-hour idle-claim expiry, and 3/4/3 queue mix are Fundlix choices, not requirements of those projects.

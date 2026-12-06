**English** | [简体中文](application-integration-roadmap.zh-CN.md)

# Application and integration roadmap

**Status: Planned (2026-12-06).** Deep asynchronous research, autonomous research, and trustworthy financial execution remain the core direction. This is a future application track for a personal research workspace, not a claim of implementation, release, deployment, or verified support. No version numbers or release dates are assigned. Before implementation, inspect current main, existing candidates and evidence; extend rather than duplicate equivalent capabilities.

| Work package | User outcome | Reuse and acceptance boundary |
| --- | --- | --- |
| P0 · Delivery adapters | Opt-in morning/evening briefings, research completion and authorized market-movement alerts | Reuse scheduled research, report revisions and email delivery records; distinguish channel receipts, recipient authorization, deduplication, throttling, cancellation and unknown outcomes. No parallel task or authorization owner. |
| P0 · Lark | Authorized research summaries and links to a bound group; assess direct messages later | Start with explicitly configured one-way group push, server-only secrets, disabled by default and actual test-group readback. Direct messages and membership events require separate permissions and qualification. |
| P0 · WeCom | Authorized research notifications to a bound test group | Group webhook adapter with business response validation, target allowlists, secret rotation, revocation and retry. No unverified claim of direct messages or bidirectional chat. |
| P0 · Report cards | Shareable fund-analysis cards and report summary images | Render an immutable report revision deterministically; check values, currency, as-of time, dimensions and access. Personal holdings are not public by default. |
| P1 · Image generation | Report covers and educational investment illustrations | Controlled provider, explicit authorization and separate cost budget, known/unknown attempts, output validation and artifact readback. Image models do not supply authoritative financial numbers or charts; render exact text in code. |
| P1 · Event triggers | Authorized external events start predefined research | Validate source, authorization, event identity, replay and duplicates; reuse existing scheduling/research entry points rather than allowing arbitrary webhooks to authorize tools. |
| P1 · Self-hosting and delivery observability | Easier deployment, upgrades, backup recovery and status diagnosis | Reuse persistence and recovery. Verify source, artifact and environment bindings separately; inspect real user paths. Distinguish queue, provider and delivery states. |
| P2 · Optional identity providers | Simpler cross-application sign-in when justified | Separate authentication, application authorization and historical business identities. Do not broaden access by default. |

## Delivery principles

Write public designs and independent examples first, then propose implementation under the existing module contracts. The [engineering reader](https://hpoenixf.com/eff-agent-article/en/) owns essays; this repository owns the roadmap, implementation and evidence, not mirrored article bodies.

Identify consumers, inputs, outputs, existing fact owners, least privilege, costs and recovery before implementation. Prefer CLI/API first. Mock transport is not real integration evidence. Separate durable commitment, provider acceptance, actual client visibility and user reading. HTTP 200/202 is not final delivery; reconcile uncertain paid or messaging attempts before retrying.

Use synthetic data, test accounts and environment placeholders. Do not commit actual credentials, private holdings or raw logs. Integrations remain opt-in, external sharing requires authorization, and links do not bypass access controls. Qualify implementation, offline tests, real service integration, public releases and website publication independently.

Existing foundations: [scheduled delivery](../schedule-delivery.md) · [deployment recovery](../deployment-recovery.md) · [action confirmation](../action-confirmation.md) · [main roadmap](v1-to-v2.md).

# v1.0.15: owner schedule management

The [fixed source candidate](https://github.com/hpoenixf/open-etf-agent/pull/93) provides owner-scoped listing for one-time scheduled tasks, Daily Watch and digest settings. It includes a relative-time preview, explicit confirmation, guarded HTTP integration, durable one-time insertion and duplicate-confirmation protection.

The package exposes reusable source APIs, not a newly deployed sidebar. Existing hosted recurring control, email delivery and private GUI integration are outside this package validation. No live task or message was sent by the release checks.

- Use `src/schedule-management-read.mjs` to assemble the owner-only view.
- `src/schedule-confirm-http.mjs` provides the host-bound confirmation handler. The host resolves a trusted origin and owner session; client identity never grants scheduling admission.
- `src/schedule-once-native.mjs` connects a stored draft to the native one-time scheduler with a scoped existing admission.

[Exact implementation Verify](https://github.com/hpoenixf/open-etf-agent/actions/runs/46851749339) · [Release PR and candidate checks](https://github.com/hpoenixf/open-etf-agent/pull/93/checks).

# One tool menu per turn (#253)

An ordinary Auto research Run could receive its optional first-turn intent tool
again after a Chat Completions → Responses fallback. Chat removed the tool in
its encoder, while Responses accepted the whole Runtime list. Two different
wire menus could therefore come from the same selection.

Runtime now projects the Host-approved definitions in registration order. It
applies first-turn, evidence and controlled mid-run eligibility before the
optional on-demand menu. It checks the returned proposal against the same
selection before dispatching any calls. Host validation, authorization and
phase-specific refusals still apply. No public configuration, grants, request
receipts or additional registries are introduced.

The Chat adapter no longer decides whether to hide the intent selector.
Both encoders require a unique, losslessly serializable name and schema;
invalid mappings fail locally with `PROVIDER_TOOL_MAPPING_INVALID`.
The explicit final-answer-only contract still sends no callable tools.

## Repeatable checks

Run from the repository root on the supported Node version with
`OPEN_ETF_TEST_POSTGRES_URL` set to an isolated, provisioned test database.
The protocol and intent tests require PostgreSQL for full coverage.

```sh
node --test --test-concurrency=1 \
  test/turn-tool-surface.test.mjs \
  test/provider-failover-runtime.test.mjs \
  test/research-intent-persistence.test.mjs \
  test/postgres-runtime-model-protocol-swap.test.mjs \
  test/research-tool-menu.test.mjs
```

The checks compare the actual outbound synthetic wire objects across a route
switch, a paused Worker and continuations. They exercise cancellation, loss of
permission, hidden calls, the controlled mid-run exception, unchanged original
results and request receipts, and cold CLI readback. They do not send provider
requests over the network. A real-model check of the exact candidate is still
required before a behavior-changing release.

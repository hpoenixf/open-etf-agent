# #214: one Daily Run is readable from Workspace and Research CLI

This provider-free proof is based on
[`a595a733776f3cd7428bb1c33616eb418d38b57c`](https://github.com/hpoenixf/open-etf-agent/tree/a595a733776f3cd7428bb1c33616eb418d38b57c)
and changes no product code. It uses the real Workspace Web and dedicated
scheduled Worker roles, the real Research CLI in a fresh process per call and
isolated PostgreSQL 17.12 with a restricted runtime role. Model and email
transports are synthetic. Only the first delivery fixture attempts a send, and
returns unknown without a network request.

## Shared objects, different surfaces

1. A confirmed Watch posts a fixed local-date occurrence. The Worker admits
   its original conversation/message, and the browser-visible Watch history
   supplies those identifiers and the Run ID. No test-only identity projection
   is used.
2. Workspace opens `run-progress@1`, retains its cursor, discards the next
   response and reconnects through an independent HTTP request. In between,
   Research CLI `run inspect` sees the same Run active and not cancelled. When
   work finishes, the retained cursor returns the terminal delta with no
   repeated prefix.
3. The Workspace `/body` endpoint and CLI `report inspect` read the same
   original publication. The latter's receipt has the same Run/root, revision
   and body SHA as the Watch and authorized Web response. This fixture publishes
   a Daily answer body, not a separate Markdown artifact: CLI
   `reportStatus=not-created` is expected.
4. The next occurrence of that Watch is explicitly cancelled with `run cancel`
   while its synthetic model request is held. Workspace and CLI both see
   `cancelled` after settlement. No body or delivery was produced for it.
   The already-started synthetic request is retained in capacity history,
   not called again or treated as refunded.
5. Reopen Workspace and its Worker, then re-read through the original commands.
   The publication, receipt, capacity records and unknown delivery remain
   unchanged. The same old cursor has no more events; presenting the other
   Run's cursor resets safely. Wrong-origin access is refused. Exactly two
   initial synthetic requests and one simulated delivery attempt were made
   across both occurrences, with zero new dispatch on cold read/sweep.

## What this does not imply

- Workspace progress uses finite JSON cursor batches, not a persistent stream.
  The fixture discards an actual response and reconnects; it is not claiming
  SSE support.
- Local Research CLI can inspect, read the report/publication, inspect
  capacity, and request cancellation through the original owner-bound
  project. It does not subscribe to Workspace's cursor stream. The pure Agent
  CLI remains independent, and is not a hosted-project client. Direct local
  project access with its PostgreSQL authority does not prove remote CLI
  login or end-user permission parity.
- Workspace projection exposes terminal cancellation and publication, and
  the explicit CLI command separately reports the request. A persistent
  `cancel-requested` snapshot or shared event stream for both clients is not
  shown here. Delivery settlement remains a separate ledger;
  `report inspect` is not a delivery receipt reader.
- This is one fixed Daily flow. It does not prove different provider or
  Harness performance, independently replaced evidence sources, concurrent
  multi-host cutover, real billing/email, or a hosted rollout.

## Reproduction and CI

With the existing runtime and Daily schema applied to a disposable PostgreSQL
database, run the suite with a restricted application role:

```bash
OPEN_ETF_TEST_POSTGRES_URL=... node --test --test-concurrency=1 \
  test/postgres-runtime-daily-cross-client.test.mjs
```

The filename enters the existing `test/postgres-runtime*.test.mjs` glob in
[`v118-postgres.sh`](../../scripts/acceptance/v118-postgres.sh), and matches the
PostgreSQL workflow's `test/*postgres*.test.mjs` path filter. The general suite
does not claim green PG coverage when the test is skipped without that URL.

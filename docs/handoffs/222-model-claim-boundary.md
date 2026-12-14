# #222 first slice: bind Runtime model claim effects once

Base: [`631f2a3984ada2c52ab59cddd7c671a775393057`](https://github.com/hpoenixf/open-etf-agent/tree/631f2a3984ada2c52ab59cddd7c671a775393057).
This is a governance change to original ownership, not an engine, scheduler,
publication, lifecycle, database migration or deployment change.

[Runtime](../../src/runtime/driver.mts) takes the original fenced claim, then
binds [model-side effects](../../src/runtime/model-claim-effects.mts) once:
reserve the model budget, seal a validated proposal, finish the Run, optionally
confirm terminal acknowledgement, and release. Regular model proposals and both
managed-compaction reservation paths use the same bound model operation.
Admission/gateway still own physical request tickets and usage; Publication
still owns verified results. The resolver does not assign Run, grant, attempt,
claim, or receipt identity, and does not write any persisted schema version.

PostgreSQL requires asynchronous reserve, seal, finish and release at claim
setup before provider or tool dispatch. A rejected native claim is cleaned up
only by its original `releaseAsync` if available. If it is missing, the claim
remains held until its existing release/expiry path. The separate, retained local
fixture mode binds its existing synchronous operations and does not have to
implement native methods. Ephemeral Agent calls do not have a claim at all.

Successful native finish still commits terminal state and clears its lease
together. Missing native COMMIT acknowledgement remains an observation, not a
new write or proof of cancellation. Only the existing same-fence terminal
proof can preserve a verified completed result; an unconfirmed unknown
acknowledgement does not release or redispatch the possibly-active claim.

## Reproduction and scope

The four new real-PG regressions remove a single native method at a time from a
claim, leaving synchronous traps in place. They assert no dispatch, release
only through the native capability, no competing takeover when release is
absent, and eventual exact Run, budget, receipt and publication readback on
the intact path. The final read uses a fresh Session handle and increments
neither model usage nor publication count.

```bash
OPEN_ETF_TEST_POSTGRES_URL=... node --test --test-concurrency=1 \
  test/postgres-runtime-model-claim-contract.test.mjs \
  test/postgres-runtime-terminal-ack.test.mjs \
  test/postgres-runtime-async-scope.test.mjs \
  test/postgres-runtime-admission-active-expiry.test.mjs \
  test/postgres-runtime-daily-brief.test.mjs \
  test/postgres-runtime-daily-cross-client.test.mjs \
  test/postgres-runtime-model-protocol-swap.test.mjs \
  test/postgres-runtime-schedule-once.test.mjs
```

The new test enters the existing PostgreSQL `test/postgres-runtime*.test.mjs`
qualification glob. General local CI skips the real-PG file without its
fixture URL; provider/SMTP transports are synthetic. No actual credentials,
billable calls or delivered emails are required.

Remain out of this slice: tool-specific effects, heartbeat/renewal and normal
read selection, Session/Admission parity, protected-source I/O and external
delivery contracts. This change does not claim all Runtime persistence has
been normalized; keep #222 open for the remaining effect boundaries.

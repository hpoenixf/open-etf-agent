# Sanitized paid acceptance diagnostics

Use `scripts/acceptance/paid-run-diagnostics.mjs` from an explicit acceptance
runner. It writes a separate, immutable `*.safe.json` artifact for one
synthetic sample/attempt. It does not authorize a paid call, configure a
provider, modify quotas, or read old runs. Do not enable it in a production
listener or pass raw logs or a provider response into it.

Each row has only `sampleId`, `stage`, `durationMs`, `code`, and
`usageReceiptComplete`. The ID is constructed from the workflow and a small
synthetic sequence number, not a Run, account, recipient, or provider ID.
Durations are monotonic elapsed milliseconds for observing the boundary, not
timestamps, provider latency claims, or an accounting measurement.

| Stage | Record when you have witnessed |
| --- | --- |
| `authorization` | The requested synthetic scope was `authorized` or `refused`. A later guard can still refuse the dispatch. |
| `reservation` | The original admission owner `held` or `refused` a reservation. An admission ticket alone does not establish that the network adapter was called. |
| `physical-dispatch` | The approved transport adapter was actually invoked (`attempted`), or the guard and transport witness prove `refused-before-dispatch`. An invocation does not prove an upstream received a request. |
| `provider-receipt` | A normalized `response-received`, a `provider-rejected` response, `usage-incomplete`, or `outcome-unknown` after an attempt. Only an accepted and complete usage receipt may set `usageReceiptComplete: true`; amount, original response, and token counts stay in their existing owners. |
| `cold-read` | The original result was `verified`, failure/held state remained `unchanged-after-failure`, or the read was `unavailable`. This stage never submits or delivers anything. |

Only report observed stages. In particular, do not infer a refusal from a
missing receipt: after a transport attempt without a known result, record
`outcome-unknown`. Do not use this artifact to release held spend, retry, replace
a product result, or resend an email. Only the original admission and delivery
owners can settle those facts. If the observer itself dies before writing,
the missing artifact is not evidence that nothing happened.

## Offline rehearsal

Build first, then run the two synthetic workflows. The Watch fixture requires
`OPEN_ETF_TEST_POSTGRES_URL` to point to a disposable PostgreSQL with the
restricted fixture role and runtime/scheduler schemas (see
[`scripts/acceptance/v118-postgres.sh`](../../scripts/acceptance/v118-postgres.sh)).
Neither workflow sends model traffic or mail externally.

```sh
npm run build
export OPEN_ETF_ACCEPTANCE_DIAGNOSTICS_DIR="$PWD/test-output/paid-diagnostics"
node --test --test-name-pattern='source-bound PDF acceptance distinguishes' \
  test/local-gui-owner-pdf.test.mjs
node --test --test-concurrency=1 \
  test/local-gui-daily-openai-trial.test.mjs test/paid-run-diagnostics.test.mjs
```

Use a fresh output directory on each rehearsal, since sample files are not
overwritten. With no output override, the fixtures read back and remove their
own copies. PDF exercises pre-dispatch refusal and transport failure; Watch
exercises accepted usage, a permit withdrawn before dispatch despite an
admission record, and transport failure. Cold reads retain the previous result
or conservative reservation and bring no extra attempt or delivery.

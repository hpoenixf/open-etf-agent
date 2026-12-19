# Stage release coordinator (unwired)

This module is a Stage-only PostgreSQL state machine for #556, not a release
launcher. It never calls a provider, runs the grader, pushes a ref, or becomes
a publisher. The existing Stage operator must first prove the exact release
ref, candidate commit/tree, package version, frozen case plan, required CI
and provider-free rehearsal. No deployment or change to the live workflow
is implied by installing these files.

Use the repo's existing `pg` dependency and pass an explicitly configured pool
for a dedicated Stage database and role. No connection string, secrets, model
responses or prompts belong in this module or its logs. The explicit
`releaseStageSchema` DDL is intended for a separate provisioning identity in a
fresh Stage database. A runtime role should have schema USAGE, table
SELECT/INSERT and only column UPDATE on versions.used and
runs.state/original_digest/verdict, with no ownership, DELETE or DDL grant.
Methods fail closed on a mismatched database/role/login. They neither discover
credentials nor substitute for network or database permissions.

1. `freezeCohort({ planBytes, cohort, runIds, parallel: 2, budget: 100 })` stores
   the candidate and plan binding, the ten-case order, prompt/rubric digests,
   and the ten **existing stable Run IDs** in plan order. Only the authorized
   Stage operator should call it. Same bytes and Run IDs return the same
   binding; a changed plan requires an explicitly approved different
   cohort. This does not reauthorize the same frozen tuple.
2. `claim({ ...binding, caseId, runId, promptSha256, rubricSha256, rubricVersion })`
   returns `dispatch: true` only to the caller whose newly committed
   transaction recorded intent. Take the existing product worker lease and
   dispatch at most once. A repeated request is readback only. Budget is
   reserved once in the version row, even if the request never reached the
   provider. It is never refunded by this API.
3. On reconnect, call `report(binding)` first. A lost COMMIT response, crash
   or timeout is not a fresh authorization. Pending intent or unknown holds
   its slot and blocks that case across cohorts within the same version.
   Only an authorized worker/reconciler with reliable evidence may record
   a terminal outcome using `settle(tuple, result)`. Missing receipts alone
   do not establish that a request was never sent. The same original and
   optional verdict can be replayed; changing either requires a separate
   grading workflow, not mutation here. Unknown can be reconciled to sent,
   never to not-sent. There is no expiry or automated release of quarantine.
4. Report snapshots are read-only and preserve plan order, with sent,
   same-Run originals and qualified counters. Unknown/missing do not drop
   rows. The worker is responsible for proving that its evidence came from
   the bound Run and pinned public Eval; this coordinator does not attest
   to provider execution, evidence contents, or grader selection.

Run the provider-free in-memory transaction model and the default skipped
PostgreSQL probe:

```sh
node --test test/release-stage-coordinator.test.mjs test/release-stage-coordinator.pg.test.mjs
```

For the stronger regression, supply
`FUNDLIX_STAGE_COORDINATOR_TEST_URL` via approved environment injection. It
must be a localhost URL for a **fresh disposable PostgreSQL database**, named
`fundlix_stage_coord_test` or a permitted suffixed variant, with a login of
the same name. The test creates only the dedicated coordinator schema,
using two independent pools and synthetic cases. It fails if the schema
already exists; use a new test database rather than run it against any
existing Stage/production database. No quantities are sent to a model.
Run the same command with the variable present. Publisher serialization
and live product worker lease binding remain separate integration work.

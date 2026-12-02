# 1.0.27 scheduled delivery WIP

## Source and scope

- Common main: `7ecf21c8c3c0d6e069cd5cf2350e14f3feeaaa57` (1.0.15).
- Candidate branch: `wip/main-agent-v127-schedule-delivery`.
- Acceptance freeze: `engineering/v127-acceptance.md`.
- Exact dependency: `src/action-confirmation.mjs` is copied unchanged from
  1.0.16 WIP `bb735dfbf519440113d9cff01601c2ddc4865500`. No other owner's WIP,
  Session, Admission, Research Project or package lock has been edited.

## First executable checkpoint — 2026-12-02 Asia/Shanghai

Implemented: PostgreSQL task revisions, native occurrence identities, exclusive
claims, missed-slot ledger, immutable action receipts, generated report storage,
mail intent/settlement records and authenticated callback projection. The public
CLI and host-injected API support preview/confirmation, once/interval/daily,
09:00/20:00 briefings, pause/resume, reschedule and cancellation. A separate native
adapter invokes the original one-time scheduling port and research worker.

Executed on Node **26.11.1**, PostgreSQL **17.12**, node-postgres **8.23.1**:

```sh
node --test test/schedule-delivery-model.test.mjs
V127_NODE=/path/to/node-26 \
V127_PG_BIN=/path/to/postgres/bin \
V127_PG_DRIVER=/path/to/pg/lib/index.js \
bash scripts/acceptance/v127-postgres.sh test/schedule-delivery-postgres.test.mjs
```

The model/CLI group passed **4/4**; real disposable PostgreSQL group passed
**11/11**, no skips. PostgreSQL assertions cover six concurrent claimers, one
mail attempt, byte-stable full report, eight duplicate callbacks, immutable
revisions, missed occurrences, cancellation during destination resolution,
unknown effects without retries, native receipt adoption, stale decisions and
owner/guest/workspace isolation. Relay acceptance explicitly returns
`delivered: false`; only a matching authenticated delivered event changes it.

The first local attempt could not create a Unix-domain socket (`EPERM`), and
11 integration cases failed at connection setup before their assertions. The
runner now uses loopback TCP and starts the database and tests in the same
execution lifecycle. The subsequent real PostgreSQL run above passed; no
in-memory SQL replacement was used.

Still in progress: actual process interruption and database restart drills,
complete original Research Project generation path, operational guide and
bounded edge-case review. This checkpoint is **not** full candidate acceptance.
No real provider, mail recipient, production scheduler, deployment or GUI ran.

## Process and native execution checkpoint — 2026-12-02 Asia/Shanghai

Previous remote checkpoint: `16639938e9fcfa7734add54919065db45931c63d`,
tree `edeccbbe7491c3bb7cf15699dc095b7a4235652e` (read back equal to local).

The original native Session rejects confirmation at or after the due instant.
The first real native integration run caught `SCHEDULE_CONFIRMATION_TOO_LATE`
with zero model calls. The adapter now prepares the next native occurrence
when the owner confirms the task, and prepares the following occurrence after
a recurring run. At the due instant it only wakes the previously confirmed
original worker. A slot without a durable native confirmation fails visibly;
it is never silently re-dated. Preparation and read-only receipt adoption are
stored separately from the external generation attempt.

Full current candidate command:

```sh
V127_NODE=/path/to/node-26 \
V127_PG_BIN=/path/to/postgres/bin \
V127_PG_DRIVER=/path/to/pg/lib/index.js \
bash scripts/acceptance/v127-postgres.sh
```

**22 passed, 0 failed, 0 skipped** on Node 26.11.1, PostgreSQL 17.12,
node-postgres 8.23.1; duration approximately 10.4 seconds. This was a new
`initdb` cluster, loopback TCP only, removed on completion.

Additional verified paths:

- Original Research Project: read the imported synthetic source, save the full
  report, finalize, copy its verified bytes to PostgreSQL, then pass the exact
  full text/hash to fake mail. Once and recurring native execution both ran.
  The recurring task's next occurrence was already confirmed at its original
  future instant. Reopening and sweeping did not add a model or mail call.
- Four separate CLI processes contended for one occurrence: one generation and
  one mail invocation.
- Real `SIGKILL` before the fake native receipt: a new process retained
  generation unknown across repeated sweeps, with one generation attempt.
- Real `SIGKILL` after the fake native receipt but before queue settlement:
  a new process adopted byte-identical evidence without generation replay.
- Real `SIGKILL` after fake relay acceptance: a cancelled task retained delivery
  unknown and its full report. Fresh sweeps sent no mail. Only a matching
  trusted callback resolved the historical attempt as delivered.
- Actual PostgreSQL stop/start: a new CLI read identical revisions, report and
  delivery settlement, then swept without another execution or send.

No live model, real mailbox, production scheduler or private GUI was used.
Operational documentation and final bounded review remain to finish.

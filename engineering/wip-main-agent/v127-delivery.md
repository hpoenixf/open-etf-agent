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

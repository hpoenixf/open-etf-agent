# v1.0.24 integration amendment — 2026-12-03

## Frozen scope before implementation

Prior qualified WIP: `5a6add523b31e10128aa3134f69b4058f201b160`.
New published main dependency: `4f4b479279faed343520117fd4adef85d4c8119d` (v1.0.18).
Fallback qualification dependency, local composition only: `359e19bf4b640c3e5610c570ece4ce68f8ac2808`; apply its own single-commit delta from `0138a73d9b6643bbdb3f4f3416bb73119c234536`, never its older whole branch tree.

Main has added the .16 confirmation, .17 recovery rehearsal and .18 PostgreSQL persistence since the prior qualification. This amendment preserves the original acceptance and result. The WIP receives those public stable dependencies as a normal single-parent content update; no merge or force push is authorized.

The initial composition exposed two concrete defects: ordered delivery calls SQLite's raw `prepare` interface while the current Session uses the existing `row/rows/change/hasTable` protocol; and delivery readback bypasses the Project's selected persistence binding. PostgreSQL also needs an explicitly installed append-only delivery table. Runtime must never create the table or drop old state.

Owned paths: `src/research-delivery-parts.mjs`, the thin delivery additions in `src/session.mjs` and `src/research-project.mjs`, `src/postgres-schema.mjs`, optional-table capability checks in `src/postgres-client-worker.mjs` / `src/postgres-rows.mjs`, an additive `scripts/deploy/postgres-research-delivery.sql`, packaging that migration in `scripts/build.mjs`, dedicated recovery fixture/test changes and this lane's documentation/receipts. Admission, Runtime, Gateway and .23 route policy remain owned by their existing implementations; qualification overlays them only in a separate local checkout.

## Required evidence

1. A disposable PostgreSQL 17 database with a non-superuser, non-DDL, non-bypass-RLS runtime role. An ordinary .18 project must remain readable/runnable before migration. A Run declaring ordered delivery must fail before model dispatch until the additive migration is installed. An existing row/owner and its bytes must survive migration. Runtime cannot update or delete delivered facts; another scope cannot read them.
2. Original Worker stops by actual SIGKILL after the first committed section but before its tool result checkpoint. A fresh PID reconciles the existing receipt and finishes through original Publication. Text, PDF citations, chart payload, ordinal chain, settled tickets and debits remain exact; no SQLite fallback appears.
3. Actual SIGKILL during a subsequent model request retains the original outstanding ticket and prior delivered bytes across independent readers and repeated recovery. No implicit model resend or refund.
4. Project-level recovery/output opens the persisted PostgreSQL scope through the original Project helper. Repeated reads do not initialize local stores or erase state.
5. The separately composed .23 route implementation must preserve a committed section on a proved rejection and an unknown/incomplete provider result. No fallback after an unknown result; no replay of prior effects.
6. Reuse prior 15-case evidence and run only the affected local dialect/project cases, plus the new PostgreSQL and fallback boundary paths. Record failures rather than replacing them with successful reruns.

No live provider, production project, hosted database, real mail, GUI deployment, main push, tag or Release is included.

## Results

The published .18 dependency is integrated without replacing the original delivery protocol. The five affected SQLite process/Project paths pass, and all four new PostgreSQL paths pass with Node 26.11.1, PostgreSQL 17.12 and pg 8.23.1. The original build passes and carries an exact copy of the additive migration. The original .18 base migration is unchanged.

The first PostgreSQL probe exposed a test-harness omission: an explicitly named legacy Run was passed to `run` before `submitRun`. It correctly failed `UNKNOWN_RUN`; dependent migration cases then refused the missing optional capability. That development probe was interrupted after its four failures because the failed test had left owner handles open. The harness now explicitly submits and closes handles in test cleanup. The subsequent complete four-case run passes; no failed task is removed from that prior probe. Source/output digests and exact commands are in the adjacent receipt.

Fallback composition remains a separately frozen local check until its receipt is appended. This amendment does not claim release qualification or production cutover.

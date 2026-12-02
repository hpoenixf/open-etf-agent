# 1.0.27 scheduled delivery acceptance freeze

Baseline: `7ecf21c8c3c0d6e069cd5cf2350e14f3feeaaa57` (main, package 1.0.15).
Candidate: `wip/main-agent-v127-schedule-delivery`. No main push, tag,
release, production scheduler change or real mail is authorized.

## Reuse and ownership

- Reuse 1.0.15 `previewScheduleDraft`, `createNativeOnceSchedulePort`,
  `scheduleRunId`, native `workResearchTask` and report inspection.
- Reuse 1.0.16 `src/action-confirmation.mjs` **unchanged** from
  `bb735dfbf519440113d9cff01601c2ddc4865500`; source blob is verified before
  acceptance. The owning WIP remains untouched. Its journal arbitrates user
  decisions; the PostgreSQL transaction owns the actual scheduling mutation
  and matching read-only receipt.
- Own `src/schedule-delivery/*`, `test/schedule-delivery-*.test.mjs`,
  `test/fixtures/schedule-delivery-*`, `scripts/acceptance/v127-*`,
  `docs/schedule-delivery.md`, and this acceptance/handoff evidence.
- No changes to package/lock, Session, Admission, Research Project or private
  GUI. PostgreSQL's injected pool is the existing node-postgres protocol; the
  integration runner selects a local driver without altering the lockfile.
- Data, cluster, socket, port and confirmation journals are isolated under
  this candidate's temporary directories. No real addresses or credentials.

## User paths and pass conditions

1. Owner previews an immutable draft, explicitly confirms it, then reopens
   the CLI. Repeated confirmations preserve one native receipt. Expired,
   cancelled, guest, stale revision and cross-workspace requests cannot mutate.
2. One-time, interval, daily and early/late briefing definitions share one
   task model. Pause/resume, replace timing and cancellation retain immutable
   revisions and execution history. Editing never erases old output.
3. Two workers contend in real PostgreSQL; one occurrence and one claim win.
   A bounded sweep records missed slots, never silently sends a backlog, and
   is restartable. No unknown external effect is automatically redispatched.
4. Native execution uses the original scheduled research entry. The resulting
   full report and SHA are frozen before optional mail. Generated,
   relay-accepted, delivery-unknown, definite failure and proven delivered
   remain distinct. Relay acceptance alone never implies delivery.
5. Cancellation before dispatch produces no call. Cancellation after dispatch
   preserves the known/unknown external outcome and blocks future occurrences.
   Unknown dispatch after a killed process remains unknown on a fresh worker;
   only a matching read-only native proof may resolve it.
6. Mail callbacks are trusted host input, scoped to the original occurrence,
   attempt and payload. Repeated events are idempotent; contradictory or stale
   events cannot overwrite stronger evidence or another report.
7. Acceptance uses a real disposable PostgreSQL server, controlled clock and
   synthetic generator/mail. At least one complete path uses the original
   Research Project and worker. A new CLI process reads the saved evidence.

## Evidence and boundary

Focused commands, exact versions, counts and receipts are recorded in the
handoff only after execution. Production scheduling, real mail receipt,
private GUI mounting and unconfigured live model providers remain unverified.
Merge gate: compose 1.0.15/.16 and the hosted PostgreSQL profile, then exercise
authenticated owner/guest routes and a real native report without duplicating
the existing common runtime acceptance suites.

# Daily Watch / Digest PostgreSQL boundary (#218)

The Workspace command requires a configured PostgreSQL Project. The native
Daily Watch and Digest share one PostgreSQL scope. Their contracts no longer
import the legacy SQLite writer. The Workspace server loads that writer only
on its pre-existing unconfigured programmatic fixture path; failure of a
configured PostgreSQL Project is never a selector for that path. The
`--no-experimental-sqlite` acceptance uses a separate process and the existing
native PostgreSQL adapter to claim and cold-read both kinds of schedule.
That does not claim the entire Workspace process is free of all SQLite imports.

## What remains before removing the temporary writer

1. Give the Daily HTTP tests one reusable disposable PostgreSQL provisioning
   path. Apply the existing schema as the migration owner, then open each
   fresh Project (distinct UUID/scope) as the restricted runtime role.
   `daily-http-workspace.mjs` now does this for the v118 test run: busy/edit
   and stored mail preference (Watch); full report, fresh membership and
   no duplicate after a cold reopen (Digest). The ordinary no-PG suite
   still exercises the original scenarios until the legacy fixture is retired.
   Keep
   the pure Agent CLI and presentation-only browser tests independent of a DB.
2. Move the Watch/Digest and adjacent behavior fixtures to that path. Keep
   edits, consent boundaries, Watch/Digest membership, original baselines,
   source refusals, and old/unknown delivery assertions from
   `local-gui-daily-watch`, `local-gui-daily-digest`,
   `local-gui-daily-continuity`, `daily-brief-web-recovery`,
   `daily-brief-budget`, `daily-web-url-refusal`, and
   `scheduled-smtp-daily`. Move the deliberate sidecar mutation cases to
   scoped native receipts or audited fixture seeding without broadening the
   runtime role. For Owner recommendations/recent context and feature tests
   that create a Daily Watch, keep the exact RLS/owner identity and use the
   native ledger instead of testing a second production backend.
3. Keep actual Web/Worker restart, unrelated Project denial, and the original
   report/no-resend proof, rather than dropping SQLite parity cases without
   checking their scenario equivalents. Then remove the programmatic fallback,
   its source writer, and the compatibility export as a separate checked batch.

The documented offline `migrate-daily.mts import|verify|initialize-empty`
commands are separate. Import/verify read an existing, quiesced copy and
preserve migration/hold semantics; the native service does not invoke them.
Do not remove a supported recovery command, move old active files, or infer an
empty ledger solely from an absent directory as part of retiring the writer.

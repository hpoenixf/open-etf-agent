# Daily Watch / Digest PostgreSQL boundary (#218)

The Workspace command requires a configured PostgreSQL Project. The native
Daily Watch and Digest share one PostgreSQL scope. Their contracts no longer
import the legacy SQLite writer. The Workspace server loads that writer only
on its pre-existing unconfigured programmatic fixture path; failure of a
configured PostgreSQL Project is never a selector for that path. The
`--no-experimental-sqlite` acceptance uses a separate process and the existing
native PostgreSQL adapter to claim and cold-read both kinds of schedule.
That does not claim the entire Workspace process is free of all SQLite imports.

## Verified native PostgreSQL fixtures

`daily-http-workspace.mjs` uses the existing v118 disposable database and its
restricted runtime role. Each scenario pins its own fresh Project directory
and UUID, and the fixture grants no database administration. Fixtures close their
listeners and remove local scratch files; v118 removes the disposable database
after the suite. The native variants reject sidecars and read the same Project
on cold reopen.

Both core Daily suites now have native variants for all nine storage-backed
scenarios: Watch timing/edits, held Shanghai slots, cold Run reconciliation,
ambiguous delivery and retained consent; Digest membership/privacy, late
withdrawal, accepted-delivery recovery and full original Markdown/HTML.
The Resend option-shape test is pure and does not use a store. The original
SQLite variants remain until the remaining callers below are ported.

The same v118 lane now includes native variants for continuity and the Daily
Brief budget/recovery fixtures. They check the original baseline and time
windows, 25 search/60 tool closeout with the exact final body after reopening,
a valid original citation after a real validator rejects a synthetic redirect,
and retention of settled source records after a pre-dispatch URL refusal.
The intentionally manufactured v1 SQLite-format upgrade case in the
continuity suite remains historical fixture coverage; it is not a product
backend test.

## Remaining live fixture callers before deleting the writer

- `exa-http-discovery` and `local-gui-linked-pdf`: end-to-end Daily paths
  constrained by Search/PDF source provenance.
- `scheduled-smtp-daily`: real local protocol and deliberate old-sidecar
  injections; move fault seeding to scoped native receipts without broadening
  the runtime role. `local-gui-scheduled-worker-role` retains equivalent PG
  and legacy split/restart cases; use the PG cases as the replacement evidence.
- `home-recommendations-owner-e2e` and `owner-recent-context-http` explicitly
  open the legacy Watch adapter for genuine Owner pages. Within the PG
  recommendation suite, finish verifying its mixed original store/read check
  before retiring that comparison; do not weaken its stale-save or owner guards.
- `postgres-runtime-daily-ledger` still seeds a legacy ledger for the documented
  read-only offline migration/held receipt tests. Move that synthetic seed
  outside the runtime writer before deleting it; keep import/verify coverage.
- `schedule-browser`, `gui-composer-effort`, and capability/Guest denial checks
  can stay on their mocks or denial fixtures; keep the pure Agent CLI
  independent of PostgreSQL.

After qualifying these behaviors, remove the programmatic fallback,
`daily-legacy-sqlite.mts`, and the compatibility export in a separate checked
batch. The documented offline `migrate-daily.mts import|verify|initialize-empty`
commands are separate. Import/verify read an existing, quiesced copy and
preserve migration/hold semantics; the native service does not invoke them.
Do not remove a supported recovery command, move old active files, or infer an
empty ledger solely from an absent directory as part of retiring the writer.

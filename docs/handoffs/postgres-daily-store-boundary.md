# Daily Watch / Digest PostgreSQL boundary (#218)

The Workspace command requires PostgreSQL. Daily Watch and Digest share the
verified Project's native PostgreSQL ledger. A programmatic Research listener
without PostgreSQL can still serve ordinary conversations but does not
advertise Daily Watch; Daily GET and write routes are unavailable and its
scheduled Worker will not start. If PostgreSQL is explicitly configured,
failure stops startup rather than opening any local Daily writer.

The independent `--no-experimental-sqlite` acceptance claims and cold-reads
native Watch and Digest through the PostgreSQL adapter. This is proof about
the Daily ledger, not a claim that the entire repository has no SQLite imports.

## Native PostgreSQL qualification

`daily-http-workspace.mjs` uses the existing v118 disposable database with its
restricted runtime role. Each native case pins its own Project directory and
UUID, and the fixture grants no database administration. Tests close listeners,
remove temporary files and assert that no SQLite sidecar was created; v118
removes the disposable database after the suite.

The native cases cover Watch timing and edits, Shanghai slots held across
restart, original Run reconciliation, ambiguous delivery and retained recipient
consent. Digest acceptance covers membership and privacy, late consent
withdrawal, accepted-delivery recovery, and original Markdown/HTML. The linked
PDF and Exa cases keep interactive evidence separate from scheduled Daily work.
Continuity, budget and recovery verify the exact final report and original
citations on cold reopen without dispatching replacements.

The split Web and Worker cases independently check Web restart during a due
slot, scheduler fencing, original delivery receipts, and separate report-copy
receipts. The SMTP suite uses only a local TLS transport; it does not send
external mail. Owner Home uses its separate PostgreSQL browser acceptance
because the v118 lane does not provision Chromium.

## Offline import, not a serving backend

`migrate-daily.mts import|verify|initialize-empty` remains an explicit operator
tool separate from both live processes. Import and verify only read a quiesced
copy of an existing ledger. An incomplete old input schema is refused
unchanged. The synthetic historical fixture proves that import from the
supported input schema leaves bytes unchanged, preserves the original Run
identity, and does not infer a missing old question revision or use it as a
new baseline. No deployed data or historical files are changed by retiring the
runtime writer.

## Current boundary (Fundlix #434)

The import/verify description above is historical. Current source never opens or
copies a legacy SQLite Daily ledger. Only explicit `initialize-empty` remains for a
never-used native PostgreSQL Project. Earlier PostgreSQL bindings, persisted receipt
readback, and no-replay handling are unchanged.

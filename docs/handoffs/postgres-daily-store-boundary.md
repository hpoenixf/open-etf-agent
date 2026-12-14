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

The native Daily evidence variants also exercise Exa discovery versus an
opened HTTPS original, interactive linked-PDF authority staying out of
scheduled Work, and an existing Watch retaining its schedule until its
actual scheduled tool profile changes. The Owner Recent scheduled fixture
creates the Watch through HTTP, executes it in a separate worker and
verifies cold readback without binding or reading Owner history.

The Daily SMTP suite uses a local TLS transport and native PostgreSQL. It
repairs only the lost status projection in the fixture, reads the original
accepted or unknown receipt, and confirms there is no new send without fresh
recipient consent. The split-process suite also verifies native Web and Worker
restart, unchanged publication, separate copy receipts, and loss of the
scheduler fence.

The offline import test now creates the released SQLite input schema and
fixed synthetic rows inside the test. It preserves malformed/import-conflict,
byte-for-byte unchanged input, and held delivery checks without importing
the old writer.

## Remaining live fixture callers before deleting the writer

- `home-recommendations-owner-e2e` explicitly opens the legacy Watch adapter
  for the Owner browser page. It needs local Playwright/Chromium in its
  qualification. The separate PG recommendation suite covers native stale
  saves and owner isolation; preserve the browser visibility and receipt
  assertions when porting the remaining comparison.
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

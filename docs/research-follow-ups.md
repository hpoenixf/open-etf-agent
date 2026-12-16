# Owner-confirmed research follow-ups

A completed Run is a report, not an open task. When the local Project operator wants to track one specific piece of original evidence, they can confirm a follow-up, edit its due date or brief consent, close it, or revoke it.

This feature uses the Project's existing PostgreSQL connection and UUID. Apply `scripts/deploy/postgres-research-follow-ups.sql` as the existing migration owner with `runtime_role` set to the same restricted application login. The application does not install schema, migrate old records, or write a parallel file. Other product paths can run without this optional table. Use the CLI only as a trusted local operator with authorized filesystem and database access; it is not an HTTP endpoint or a substitute for authenticating an account.

First read the original using `npm run research -- run report --project DIR --run RUN_ID` (a completed, published root Artifact report). Use its `report.sha256`, `revision.revisionId`, and the `sourceId` and `sha256` of one verified original source in that revision. The caller's hashes are assertions, not grants. The Project owner verifies them against saved results before writing.

```text
npm run research -- follow-up change --project DIR --project-id UUID --request change.json --confirm-owner
npm run research -- follow-up list --project DIR --project-id UUID
npm run research -- follow-up list --project DIR --project-id UUID --after "$CURSOR"
npm run research -- follow-up list --project DIR --project-id UUID --id fu-...
npm run research -- follow-up due --project DIR --project-id UUID --as-of 2030-01-03T01:00:00.000Z --approve-due-read
```

The list returns up to 32 current non-revoked follow-ups in due-time and then ID order. If the response has a `nextCursor`, pass it unchanged as `--after` to read the next page for the same Project. No cursor means the list is exhausted. Use `--id` alone for an individual item, including a revoked item's tombstone. Each page reads live state, not a frozen export. If due times change while paging, restart from the first page to see the new order.

For the first confirmation, `change.json` takes this shape (replace the example identities with the checked original):

```json
{
  "operation": "confirm",
  "operationId": "confirm-issuer-review",
  "details": {"title":"Check next issuer notice","dueAt":"2030-01-03T00:00:00.000Z","daily":false},
  "link": {
    "runId":"original-run",
    "reportRevision":"revision:sha256:ORIGINAL_ARTIFACT_REVISION_HEX",
    "reportSha256":"ORIGINAL_REPORT_BODY_HEX",
    "sourceId":"ORIGINAL_SOURCE_ID",
    "sourceSha256":"ORIGINAL_SOURCE_PAGE_HEX"
  }
}
```

For `update`, supply `operation`, a new `operationId`, `id`, `expectedRevision`, and the replacement `details` object. For `close` or `revoke`, supply the same fields without `details`. Repeating the same operation ID and identical input is safe after a missing acknowledgment; read-back returns the current state, not a superseded open item. A changed input must use a new operation ID and the latest revision. A new confirmation cannot recreate a revoked follow-up for that same original evidence. List skips revoked items, but direct lookup returns a small tombstone with ID, revision and state. The retained acknowledgment record is append-only, not an erasure workflow.

For native Daily Briefs, the operator must enable `ETF_GUI_DAILY_FOLLOW_UPS=1` in that Worker's trusted settings **and** explicitly set `daily:true` for each approved follow-up. Default behavior is unchanged. New labeled morning/evening briefs may take up to eight open, consented IDs with their revision and due instant, as of that occurrence's scheduled time. No title, evidence, report text, past conversation or scheduling actions enter that projection. Due markers are agenda metadata, not evidence or instructions. Closing or revoking excludes the item from subsequent due reads. An already admitted immutable brief is not replayed or rewritten. An uninstalled or unreadable optional table never causes a historical-context fallback.

The scope does not include ordinary answer-only reports as new follow-up bases, protected reports, edit history browsing, reminders or automatic trading, decision review, email, or historical migration.

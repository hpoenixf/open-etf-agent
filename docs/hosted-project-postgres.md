# Hosted research project PostgreSQL cutover

This candidate moves the Session and Admission owners selected by the research project. Session owns run checkpoints, writer fences, root debits and Publication revisions. Admission owns original provider tickets, capacity and local release. The project directory still owns task manifests, configuration and referenced artifacts. Recover both the database **and** that directory at one consistent checkpoint. Restore the project at the original canonical path or mount point because run records bind their artifact directories by absolute path.

## Prepare a new project

1. Pin the reviewed source commit and toolchain. Keep the current launcher, its artifact digest and the workspace checkpoint available for the publisher. Use separate disposable databases and projects for qualification.
2. Have the database administrator create a **new** PostgreSQL database and a dedicated runtime login. Use separate migration and runtime roles. The login needs no superuser, bypass-RLS, schema creation or role-management privileges. Keep all credentials and connection options in the deployment secret store.
3. Apply the versioned schema once in the new database, with an administrator connection already selected through libpq. Supply only the low-privilege role name at the command line.

   ```sh
   psql -X -v ON_ERROR_STOP=1 -v runtime_role="$OPEN_ETF_RUNTIME_ROLE" \
     -f scripts/deploy/postgres-runtime.sql
   ```

   A built release carries the exact same file at `dist/scripts/deploy/postgres-runtime.sql`. Run that path when deploying from the archive. The migration commits atomically. A second invocation refuses to replace an existing schema. For a failed invocation, inspect the original error and verify the transaction outcome before deciding whether to run it again. The application never installs its own schema. Its login can append immutable Publication revisions, stop records and releases, and can update the state tables named in the migration. The original receipt rows remain protected by PostgreSQL privileges.

4. Configure the candidate with `OPEN_ETF_AGENT_RUNTIME_STORE=postgres` and provision `OPEN_ETF_AGENT_RUNTIME_DATABASE_URL` for the runtime login. Initialize a fresh project through the normal research project entry point. Only the persistence marker and project identity belong in its metadata. Each Session or Admission operation derives a stable database scope from that project identity, owner kind and task or route identity.
5. Run the candidate's guarded PostgreSQL cases against a disposable clone using `OPEN_ETF_TEST_POSTGRES_URL`. The cases exercise independent process contention, cold readback and publication identity. See the handoff for executed commands and outcomes. Readiness requires the schema revision, scoped tables and runtime role. A missing database, missing role permissions or missing owner fails the selected operation.

## Switch writers

The release owner coordinates the live switch. Quiesce old intake and scheduler writers, and inventory every active, dispatched or unknown provider attempt before enabling new intake. Bind its original identity, debit and known outcome in the reconciliation record. A local capacity release carries no refund or remote completion. An unresolved attempt that could be dispatched again blocks that traffic lane. Preserve the old workspace and consistent database checkpoint without importing them into the new project.

Start the reviewed candidate with its new, persistent workspace and configuration. Verify startup and a synthetic local submit, inspect, capacity read, answer readback and restart under the dedicated role. Confirm original revision/content and unchanged accounting after restart. Check the clean workspace for Session or Admission SQLite files after operations. Scheduling and digest delivery already have separate owners and qualification. Their traffic change is the publisher's step.

## Roll back

Before accepting any new work, stop the candidate and restore the previous pinned launcher and routing. After a new Run or ticket exists, freeze intake and retain the candidate's database and project files together. Read back each immutable publication, active ticket and unknown attempt. Reconcile these receipts before restoring intake. A prior PostgreSQL-capable launcher must explicitly support the installed schema and persisted project marker. Keep this project's original scope and database for readback. If the old launcher uses the local backend, use its previous separately retained project only after accounting reconciliation. Never point it at a PostgreSQL-marked project.

Restore the paired snapshot to a fresh database and verify both recorded checksums before restarting the pinned candidate. Resolve provider uncertainty against the original ticket before taking operator action. Restoring old task timers or mail deliveries is outside this cutover. If the publisher cannot establish a coherent checkpoint or resolve the source of an attempt, keep the affected lane held and preserve the evidence.

## Daily Watch and digest cutover

A freeform Owner Workspace marked `postgres@1` uses PostgreSQL for its watch definitions, occurrences, digest settings and frozen digest days, even with autorun off. This is distinct from both the Session schedule tables and a host-supplied `/api/schedule-management` adapter. A worker lease prevents duplicate consumers; it does not replace a ledger. The public Workspace and Worker launcher require PostgreSQL. Historical local adapters still exist internally; this is not a migration of any old data. The filesystem outboxes remain authoritative for mail attempts.

1. Identify the running entry point, original project ID, database and project directory. If an external scheduler owns these tasks, reconcile that owner separately. Stop **all** old Web writers, combined processes and Workers. Snapshot PostgreSQL and the entire persistent project at the same instant, including `gui-daily-watch/`, all three mail outboxes (`scheduled-email/`, `daily-digest-email/`, and `scheduled-brief-copy-email/`), conversations and artifacts. Rehearse against a disposable paired restore with external dispatch disabled. Never attach a new project ID to an old ledger.
2. On schema v1, install the additive capability once as migration owner. Do not rerun the base schema. An offline project without this feature does not need the add-on.

   ```sh
   psql -X -v ON_ERROR_STOP=1 -v runtime_role="$OPEN_ETF_RUNTIME_ROLE" \
     -f scripts/deploy/postgres-daily-watch.sql
   ```

3. **Legacy SQLite is not supported by this release.** The old `import` and `verify`
   modes return `GUI_DAILY_LEGACY_IMPORT_RETIRED` without opening the old database.
   Do not move, delete, recover, or convert archived data to get startup to pass.
   Keep its original checkpoint and pinned launcher separate from the new Project.
4. A new PostgreSQL Workspace provisions its own ledger. A pre-created PostgreSQL
   Project independently verified never to have had watches can explicitly be
   initialized with its existing runtime login:

   ```sh
   node src/gui-host/migrate-daily.mts initialize-empty "$PROJECT_DIR"
   ```

   Use the same path under `dist/` for a built release. The command acquires the
   existing Worker lease, refuses the legacy directory and all nonempty or differently
   bound ledgers, then verifies the empty result on another connection. A missing file
   alone is not proof; startup will not silently initialize a pre-existing Project.

5. For an already-bound PostgreSQL Project, read back task IDs, times, revisions,
   consent, occurrence history, digest status, and the original report identity with
   Web only. Verify accepted and unknown outbox receipts before enabling its Worker.
   Preserve them without resending either state. Use a fake transport for cold-restart
   verification, including existing historical pending records with no reliable receipt.
   The PostgreSQL digest adapter must await `job.confirmCurrent()`; the synchronous
   callback does not authorize delivery.
6. If a previously used copy outbox (`scheduled-brief-copy-email/`) is missing or cannot be reconciled, leave the optional copy Worker configuration disabled. An empty replacement folder does not establish that earlier copies were unsent. Keep the primary and digest decisions separate. Start at most one Worker on the recovered project, and resume optional copying only for a confirmed future eligible slot after verifying the original committed occurrence, bound primary outcome (accepted or explicitly not dispatched), preserved copy ledger and current recipient authorization. Hold any copy when the primary outcome is unknown or the two ledgers disagree. Never backfill older slots.

Rollback before new writes: stop both roles, restore the paired checkpoint and original launcher. After any new state, first reconcile newer claims, debits, publications and outboxes; never restart an old timer against a stale SQLite copy. An unknown attempt remains held.

For the opt-in follow-up ledger in the same restricted runtime database, see [Owner-confirmed research follow-ups](research-follow-ups.md). The extra migration is not needed for ordinary chats, scheduling or mail.

## Request usage for signed-in Owners

On runtime schema v1, apply the additive capability **once** as the migration
owner before starting the Workspace and Worker. The same file is included
under `dist/scripts/deploy/` in a build. Do not rerun the base schema.

```sh
psql -X -v ON_ERROR_STOP=1 -v runtime_role="$OPEN_ETF_RUNTIME_ROLE" \
  -f scripts/deploy/postgres-request-usage.sql
```

Open a conversation and expand **模型用量** below its answer. This performs a
read, not a retry. Each row is an original model reservation, including child
work. A pre-dispatch cancellation and an uncertain dispatch are different:
only the former is marked unsent. Earlier or unmigrated Runs remain readable,
but missing token counts are unknown, never inferred from logs or filled with
zero. A completed request need not include a usage receipt.

Groups combine only the same provider, protocol and model, showing coverage
per field. Chat Completions and Responses use their own reported token counts;
Gemini output includes reported thought tokens. A total is shown only when
the provider supplied it. These are partial model counters, not a bill or a
quota; reading them does not grant model or tool access.

To verify, run `bash scripts/acceptance/v118-postgres.sh` in its disposable
qualification environment. The request-usage fixture uses a single Run with a
reported parent request, a refused child, a response without counts and an
unknown final attempt. It compares the result in another process and checks
scope isolation. The provider transport is synthetic, not a paid acceptance.

## Verify browser assets before a Stage prompt

The existing PostgreSQL quickstart checks the Workspace HTML and every static
JavaScript import reachable from the compiled `/gui.mjs`, including nested
imports. It only reads static assets for this check, verifies HTTP status,
JavaScript MIME and bytes against the exact build, and reports the failing
public asset path. A successful HTML response alone is not enough. This does
not run a model or exercise authentication.

For an already authorized Stage session, reuse the same dependency plan from
the exact deployed build and check the corresponding GETs in the browser's
Network panel on reload. Check the module status and JavaScript content type;
do not post a chat, open another endpoint, transfer cookies, or change Stage
ports or permissions to do this. This is a static delivery check, not paid
release qualification.

## Feedback on one published answer

Apply the optional migration once, after the base schema, with the same restricted role:

```sh
psql -X -v ON_ERROR_STOP=1 -v runtime_role="$OPEN_ETF_RUNTIME_ROLE" \
  -f scripts/deploy/postgres-answer-feedback.sql
```

Reopen the signed-in Workspace. Under a published answer choose **评价这条回答**,
then **有帮助**, **一般**, or **没帮助**. Choose **撤回评价** to clear the current
rating. Without this migration, existing answers remain readable and these
controls are hidden. A lost confirmation means the outcome is unknown; use
**重新读取** to check it before trying another change.

Feedback belongs to the original Session publication and workspace, not the
conversation as a whole. A changed answer requires a fresh review. PostgreSQL
retains an append-only history of ratings and withdrawals keyed by the original
Run, revision and digests, without copying answer text. A withdrawal adds a
null rating rather than deleting history. A rating never invokes a model,
edits a report, sends a notification, modifies memory, or changes a score.

### Rate the same answer from a local terminal

Use your existing private PostgreSQL Project and its authorizing local account.
Use `npm run research -- project inspect --project /path/to/project` to read
the Project's ID. Use the conversation and message IDs of the published answer
(the Workspace history link ends in `#CONVERSATION~MESSAGE`). In a source
checkout:

```sh
feedback() {
  operation=$1
  shift
  node src/answer-feedback-cli.mjs "$operation" --project "$PROJECT" \
    --project-id "$PROJECT_ID" --conversation "$CONVERSATION" --message "$MESSAGE" "$@"
}
feedback get
# Use revision, bodySha256 and version from get; do not reuse stale values.
feedback set --revision "$REVISION" --answer-sha256 "$BODY_SHA256" --version "$VERSION" --rating 5
```

Use `withdraw` with the same three checks and no rating. Re-read after an
unknown result rather than replaying a stale change. The accepted ratings are 1,
3 and 5, exactly as in Workspace; 2, 4 and free-form reasons are rejected. In a
release archive the entry is `node dist/src/answer-feedback-cli.mjs`. This local
CLI uses filesystem ownership and the existing PostgreSQL role, not a hosted
browser login. Legacy `--session` databases are not opened, migrated or deleted.

## Replying to an existing research question

When an ordinary Owner task opted in to clarification and is waiting, open
its original turn and use **补充信息 → 提交补充并继续**. The reply goes to
that question on the same Run. Continuing can use the remaining authorized
model budget. Opening the turn, refreshing it or retrying an acknowledged
reply does not start work. The original question and reply stay on the turn.

If the worker stopped between receipt and adoption, **继续原任务** explicitly
continues with the stored reply. A cancelled or expired question cannot take
a new answer. A conflicting reply is not an edit. This uses the existing
ordinary Session interaction table, not a new topic, permission or child
interaction. It does not enable clarification on unrelated tasks.

## Quoting a previous answer

Opening history does not add anything to the composer. Choose **引用这条回答**
on an eligible, published Owner answer. Review the preview or choose **取消引用**
before sending a new question. Only the selected answer is used as untrusted
context (up to 1,400 UTF-8 bytes); the original question, unrelated turns and
automatic memory do not accompany it. A quote grants no data or tool access.
This option is for ordinary questions, not PDF attachments or scheduled runs.

At admission the server rechecks the original conversation, message, Run,
revision and answer digest. If the answer has changed or is unavailable,
select again. Once accepted, retrying the same request reuses that decision
and Run. Replacing the answer requires a new message. No migration is needed.

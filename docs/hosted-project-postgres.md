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

## Which operations still use the older bridge?

- Default PostgreSQL online conversations and standard source-backed reports use native Session operations for claim, renewal, checkpoints, publication and finish/cancel. Citation-degraded output uses the same native publication transaction and keeps the original unverified markers; it does not gain a verified report artifact or a new unknown-acknowledgement recovery rule.
- Submission and provider admission still bind the same original Run, owner/fence and ticket. Delivery, child/tool or schedule capabilities do not inherit the ordinary path merely because the workspace uses PostgreSQL.
- A Project with only the report and explicit `child-execution@2` capabilities now uses the same native Session scope for the parent and every direct Child. The child's own lease, result and debit remain separately fenced. A retry of the same child-control operation reads the original immutable receipt, and a revoked or cancelled parent cannot turn a late Child result into a new publication. No schema migration is needed.
- An ordinary source-backed live Project using only the report capability also uses native Session operations when the CLI explicitly selects `--report-delivery artifact-required@1`. A published answer (including citation-degraded output) still does not satisfy this contract without a verified report artifact. An unknown Publication or terminal acknowledgement does not authorize a retry or an assumed success.
- A source-backed live report can opt into the same native path with the existing explicit allowlist for `read_page` and `save_report` (optionally `read_result`). The exact frozen tool list and source manifest still control dispatch. An unavailable tool, unselected source or missing live approval gains no authority. Explicit PDF tools or other extensions are not part of this allowlist migration.
- The existing Daily Worker runs the frozen `daily-brief-budget@1` research profile through native PostgreSQL Session transactions. An uncertain first publication does not make an occurrence eligible for email: readable committed content can still be recovered without retrying the publication or model request. Leadership, schedule definitions, occurrence identity and the independent email outbox are unchanged.
- The explicit `schedule run-due` entry point uses native PostgreSQL for the basic, source-backed live report profile. Only the original Session that positively acknowledged materializing the occurrence may claim its first fence. Publication revalidates the original confirmed occurrence under the same owner lock. Cold wakes and unknown acknowledgements cannot adopt, replay, or charge again for original work. Existing explicit recovery and specialized schedule profiles are unchanged.
- The compatibility bridge still serves specialized or direct callers, including ordered delivery, manual or specialized one-shot execution, protected documents, dynamic knowledge, older serial Children and combinations outside the qualified Child profile. The legacy child-creation queue preserves ordering but does not make its later synchronous operations native. SQLite continues to use its local Session contract.

## Roll back

Before accepting any new work, stop the candidate and restore the previous pinned launcher and routing. After a new Run or ticket exists, freeze intake and retain the candidate's database and project files together. Read back each immutable publication, active ticket and unknown attempt. Reconcile these receipts before restoring intake. A prior PostgreSQL-capable launcher must explicitly support the installed schema and persisted project marker. Keep this project's original scope and database for readback. If the old launcher uses the local backend, use its previous separately retained project only after accounting reconciliation. Never point it at a PostgreSQL-marked project.

Restore the paired snapshot to a fresh database and verify both recorded checksums before restarting the pinned candidate. Resolve provider uncertainty against the original ticket before taking operator action. Restoring old task timers or mail deliveries is outside this cutover. If the publisher cannot establish a coherent checkpoint or resolve the source of an attempt, keep the affected lane held and preserve the evidence.

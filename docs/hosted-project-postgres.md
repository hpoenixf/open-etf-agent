# Hosted research project PostgreSQL cutover

The hosted project shares one PostgreSQL binding across Session, Admission, GUI schedules and enabled Jaeger receipts. Session owns run checkpoints, writer fences, root debits and Publication revisions. Admission owns original provider tickets, capacity and local release. The project directory still owns task manifests, configuration and referenced artifacts. Recover both the database **and** that directory at one consistent checkpoint. Restore the project at the original canonical path or mount point because run records bind their artifact directories by absolute path.

## One database for the hosted GUI and scheduled worker

Set `NODE_ENV=production` on both processes. In production the project requires PostgreSQL even if the store variable is missing. Use the same persistent project and runtime database on both processes. An existing project marked `postgres@1` also requires its URL in all environments. A missing URL, an unavailable server or missing daily tables cannot select SQLite. An unmarked project cannot be converted by changing the environment. Without production mode or any database settings, local development and tests keep SQLite.

The daily schedule, per-day claims, baselines, mail status and digest history follow the project binding. The existing PostgreSQL worker leadership lock still applies. The local-only account fixture, reminders, standalone answer feedback and portfolio ledger refuse to open SQLite in hosted processes. They have no hosted database implementation here. Retain project files, delivery receipts and artifacts with the corresponding PostgreSQL checkpoint.

### Cut over an existing PostgreSQL-backed GUI

1. Stop all Web, worker, combined and exporter processes first. Preserve a paired backup, including the mail outbox. Confirm all replicas use the same project ID and have the same legacy directory contents. If copies disagree, reconcile them offline before importing. Do not run both versions concurrently.
2. With the administrator connection selected and the existing runtime role supplied, apply the daily extension once. Fresh installations also need this step after the base schema. Install the Jaeger extension only when using that exporter.

   ```sh
   psql -X -v ON_ERROR_STOP=1 -v runtime_role="$RUNTIME_ROLE" -f scripts/deploy/postgres-daily-watch.sql
   psql -X -v ON_ERROR_STOP=1 -v runtime_role="$RUNTIME_ROLE" -f scripts/deploy/postgres-jaeger-receipts.sql
   ```

3. For a project with an existing `gui-daily-watch` directory, the hosted GUI stops with `GUI_DAILY_MIGRATION_REQUIRED`. Use the existing runtime login and project directory from the **stopped** workspace. The offline import helper reads a clean v1.1.2 SQLite file in read-only mode. It rejects unexpected files, sidecars, incompatible columns and different data at the destination. Preserve any journal or WAL with its original database for recovery. Never remove a sidecar to bypass a check.

   ```sh
   node scripts/deploy/import-daily-watch.mjs --project "$PROJECT_DIR"
   ```

4. Require `verified: true` and reconcile the four counts. The helper verifies every selected field and watch ordering, both in the transaction and after reopening PostgreSQL. A repeat against identical data only verifies the snapshot. If an acknowledgement is lost, keep writers stopped and inspect the result before proceeding. After verification, archive the entire legacy schedule directory outside the active project on all replicas. The helper never removes it. A fresh project with no prior schedule needs no import.
5. Preserve any old Jaeger database offline. Check the clock before enabling the exporter. The new PostgreSQL receipt clock excludes runs admitted before initialization. Telemetry failures do not trigger a local fallback. Start the Web process first and verify schedule times, consent versions, completed deliveries and pending entries. Start one worker, then restart the Web process and check that a completed slot stays complete. Inspect the workspace for unexpected new SQLite files.

Before new writes, rollback can restore the pinned old binary and its paired checkpoint. After a new claim, edit, dispatch or delivery, stop the writers and reconcile the newer PostgreSQL state with the outbox first. A stale SQLite file could repeat a send. The helper supports only the forward migration of GUI schedules on an already PostgreSQL-backed project.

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

Start the reviewed candidate with its new, persistent workspace and configuration. Verify startup and a synthetic local submit, inspect, capacity read, answer readback and restart under the dedicated role. Confirm original revision/content and unchanged accounting after restart. Check the clean workspace for Session or Admission SQLite files after operations. Complete the GUI extension and schedule checks above before enabling scheduled traffic.

## Roll back

Before accepting any new work, stop the candidate and restore the previous pinned launcher and routing. After a new Run or ticket exists, freeze intake and retain the candidate's database and project files together. Read back each immutable publication, active ticket and unknown attempt. Reconcile these receipts before restoring intake. A prior PostgreSQL-capable launcher must explicitly support the installed schema and persisted project marker. Keep this project's original scope and database for readback. If the old launcher uses the local backend, use its previous separately retained project only after accounting reconciliation. Never point it at a PostgreSQL-marked project.

Restore the paired snapshot to a fresh database and verify both recorded checksums before restarting the pinned candidate. Resolve provider uncertainty against the original ticket before taking operator action. If the publisher cannot establish a coherent checkpoint or resolve the source of an attempt, keep the affected lane held and preserve the evidence.

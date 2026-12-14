# PostgreSQL Jaeger receipt port

Jaeger uses PostgreSQL only when the trusted host explicitly sets
`ETF_JAEGER_RECEIPT_STORE=postgres` and the project was separately provisioned.
There is no SQLite fallback; a missing or non-PG selection disables Jaeger export without stopping the Workspace. Cloud Langfuse is unchanged. The ledger holds
pseudonymous trace IDs and transport states only, never spans, prompts, model
output, credentials or collector addresses.

- Each workspace has a separate PostgreSQL scope with forced row security.
  The ordinary runtime role still has no DELETE, TRUNCATE, or schema creation
  rights. No side effects take place until explicitly initialized. A separate
  append-only owner record binds the receipt identity to the selected
  environment and trace salt. Configuration drift cannot re-key old runs.
- Begin commits an `unknown` receipt before sending. Reopening that workspace
  cannot claim the same saved trace again, even if the previous process never
  settled it. A later settlement cannot overwrite another terminal receipt.
- The clock never moves backwards. After seven days a sweep clears expired
  identifiers, timestamps and states; the now-empty slots are reused at a
  maximum of 50,000 slots per workspace. This is logical retention. Old
  PostgreSQL tuples, WAL and backups follow database retention, not this timer.

**Disposable verification:** with Node 26, installed locked dependencies, and
Docker, run `bash scripts/acceptance/postgres-jaeger-receipts.sh`. It runs first
with only the ordinary runtime schema, then with the separately installed
addon and a restricted runtime role. The composition and transport cases use a temporary
loopback-only mock collector. This gate also runs in GitHub CI. No real telemetry or model request is made and
the script does not use an existing database URL.

## Select PostgreSQL for a fresh project

The existing migration-owner workflow installs the additive
`postgres-jaeger-receipts.sql` in the same runtime database. There is no new
service or extra database. With Web, Worker and any previous exporter stopped,
a trusted project-provisioning caller can call
`provisionFreshPostgresJaeger(projectDir, { salt, environment })`. Reuse the
host's existing private configuration for those values; do not log or embed
the salt in command arguments or in the project. The helper is a typed setup
entry for provisioners, not an added CLI, migration command, or boot hook.

Only use this on a project known never to have had a previous exporter. The
helper rejects existing conversations/tasks or any old Jaeger receipt
directory, even an empty one. The project selection file holds only the
project identity. Runtime does not create or reconstruct a receipt ledger, even with that file present. The receipt clock,
binding, and states stay in PostgreSQL. A missing binding, missing clock, or
mismatched trace salt/environment suppresses exporting without stopping the
Workspace. Keep the clock and receipts together in backups.

Existing workspaces are not automatically switched. If an old ledger may
have existed, keep its files and backups untouched. A separate cutover has to
prove continuity: preserve the original time floor and unresolved receipts,
or stop export for a verified full retention window and set a safe new lower
bound. The fresh setup does not implement either transition; absence of a
file is not evidence that an older export never happened. Do not run older
binaries or competing exporters for a switched project.

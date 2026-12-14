# PostgreSQL Jaeger receipt port

This is a storage prerequisite, not a change to runtime selection. The existing
Jaeger GUI and cloud telemetry paths are unchanged. The new port is not called
by either. It holds pseudonymous trace IDs and transport states only, never
spans, prompts, model output, credentials or collector addresses.

- Each workspace has a separate PostgreSQL scope with forced row security.
  The ordinary runtime role still has no DELETE, TRUNCATE, or schema creation
  rights. No side effects take place until explicitly initialized.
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
addon and a restricted runtime role. It opens no collector socket or model
request and does not use an existing database URL.

**Before switching the Jaeger host:** assemble the port with the trusted
project identity and equivalent clock. Provision fresh bindings only where
there has never been a file-backed receipt history. An existing workspace
needs an explicit procedure that preserves its original time floor and holds
old uncertain receipts (or keeps export stopped for a verified complete
retention window). An empty PostgreSQL table is not evidence that nothing
was previously sent. Keep old receipt files and backups untouched.


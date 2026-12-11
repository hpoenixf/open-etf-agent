# Native PostgreSQL terminal acknowledgements

This candidate changes only Runtime calls whose owner already selected
`checkpointAccess: 'postgres-async@1'`. It does not select that mode for any
new caller. PostgreSQL still clears the owner and lease in the same fenced
transaction that writes terminal Run/Root state. After an acknowledged commit
there is no second release transaction. After an uncertain commit, the same
claim can read an exact terminal checkpoint and its publication from a fresh,
read-only transaction. The runtime never repeats the terminal write. If the proof
is unavailable, an unknown commit stays unknown and the original lease is not
cleared early. An ordinary rejected write may still release its claim.

The proof requires the recorded fence and original definition, a terminal
completed root, the exact attempted snapshot, and the same publication receipt
and body. It does not bless missing or different data and does not expand the
existing proof policy for protected, scheduled, response, or report paths.
Legacy paths and SQLite retain their previous behavior.

Test with `node --test test/run-control-finish-ack.test.mjs` for the offline
controller contract and existing SQLite fallback. The real PostgreSQL fixture
is `test/postgres-runtime-terminal-ack.test.mjs`; the existing
`bash scripts/acceptance/v118-postgres.sh` run includes it. It requires the
disposable PostgreSQL fixture and runs only synthetic content and model results.
It holds the real Session advisory lock during terminal write and again during
uncertain-commit proof, checks an independent Session can read while the writer
waits, checks for zero terminal-stage bridge calls, and covers success, a
committed transaction with lost acknowledgement, and rollback with unknown
acknowledgement. A committed answer must remain identical on cold readback
without another model call, terminal update, or publication.

## Remaining default-path migration

The default claimant still opens a Session that exposes synchronously locking
methods. Asynchronous node-postgres transactions cannot finish on the main
event loop if a competing same-process synchronous caller blocks that loop
waiting on the same advisory lock. Default heartbeat, admission, operator and
child/interruption paths can still reach this mix. Do not enable native finish
by inspecting store method availability or by flipping heartbeat alone.
`test/postgres-runtime-child-heartbeat.test.mjs` exercises the existing
same-owner dispatch ordering. `test/postgres-runtime-event-loop.test.mjs`
characterizes the underlying legacy wait in a disposable database.

First inventory every reachable contender for the same Session and Admission
lock scopes. Move each participating operation for the selected profile to a
shared asynchronous boundary; leave other profiles on their present route.
Verify the exact default caller with same-scope heartbeat, cancellation and
child/response competitors, another Session reading during lock contention,
and restart/unknown-outcome no-replay checks before widening activation.

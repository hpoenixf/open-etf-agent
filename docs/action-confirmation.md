# Confirm a public runtime operation

The research CLI can preview a local reminder write, accept a decision tied to the displayed card, and read the result after reopening the process. Use a private, explicitly selected directory on a filesystem with atomic hard-link creation. Reopen the same directory after a process restart. The caller supplies the conversation ID and a stable message/draft ID. The confirmation journal stores the card fields and result there. Reminder rows and native execution receipts use a dedicated PostgreSQL schema. This is a single-operator POSIX CLI, not a hosted or shared-role interface.

For a fresh local setup, have the PostgreSQL administrator create a dedicated non-owner role, then run `psql -X -v ON_ERROR_STOP=1 -v reminder_role=ROLE -f scripts/deploy/postgres-local-reminders.sql` (use `dist/scripts/deploy/postgres-local-reminders.sql` in the release archive). Set `OPEN_ETF_AGENT_REMINDERS_DATABASE_URL` using the authorized role through the environment or a protected secret manager. Keep the same private absolute directory, its `reminder-store.id` file, and the PostgreSQL database when reopening an action. The small file is generated on the first reminder write, contains only a random store identity, and prevents the old rows from appearing if a directory path is reused. An existing SQLite reminder directory is refused unchanged; there is no automatic conversion or deletion. To run the ordinary standalone Agent demo, no database or model key is needed.

```sh
mkdir -p test-output
store=$(mktemp -d "$(pwd -P)/test-output/action-example.XXXXXX")
action() {
  operation=$1
  shift
  node src/research-cli.mjs action "$operation" --store "$store" --conversation example --id message-1 "$@"
}
draft=$(action draft -- reminder add --text 'Review the synthetic disclosure' --due 2099-06-01T09:00:00Z)
printf '%s\n' "$draft"
revision=$(printf '%s' "$draft" | node -p "JSON.parse(require('node:fs').readFileSync(0,'utf8')).revision")
action confirm --revision "$revision"
action inspect
node src/research-cli.mjs reminder list --store "$store"
```

For cancellation, invoke `action cancel --revision "$revision"` while the card is pending. The CLI accepts `add`, `acknowledge`, `defer`, and `mark-shown` with their existing reminder arguments. The outer `--store` selects the native target. The default expiry is 15 minutes. Set `--ttl-seconds` to a positive whole number to select another deadline. An edited operation needs a new draft ID. Reusing the same ID, intent and TTL returns the original preview and expiry.

| State                   | What the caller can verify                                                                                                                                                                                        |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `draft`                 | The immutable card is saved. An explicit confirmation with its revision is required for dispatch.                                                                                                                 |
| `cancelled` / `expired` | The closed card cannot dispatch. A later confirm reads that decision.                                                                                                                                             |
| `executed`              | The action completed. The result matches this scope, card revision and native request.                                                                                                                            |
| `failed`                | The executor established a definite refusal. The record includes its bounded domain error code.                                                                                                                   |
| `execution-unconfirmed` | A confirmation won. Its executor can still be active, or it could have stopped before recording a result. Inspect again to adopt a receipt that proves the same operation. A repeated confirm never redispatches. |

If the native store is temporarily inaccessible after dispatch, inspection returns `execution-unconfirmed` with `recovery: "native-read-unavailable"`. Restore read access and inspect the same card again.

## Existing host intents and cards

`createActionConfirmations` in `src/actions/confirmation.mts` accepts a trusted workspace/conversation, an explicit directory and an adapter. Supply the recognized, structured request to `propose({id, intent, ttlMs})`. The adapter's `preview` calls the existing card producer. Its `execute` receives only the persisted draft. Authenticated handlers call `decide({id, revision, choice})` using `confirm` or `cancel`. Model output and ordinary research replies have no decision authority.

A host must authenticate the requester and resolve the workspace, conversation and storage directory before opening the journal. Only explicit terminal refusals established by the executor belong in `rejectionCode`. An optional read-only `lookup(draft)` returns `null` or a native proof shaped as `{revision, result}`. Verify the immutable request and scope in the native store before returning that proof. Current mutable target state alone cannot establish which action produced it.

The local reminder adapter commits its native receipt with the actual write in the existing reminder transaction. If the process stops before publishing the journal outcome, a later process can recover the original result even after the reminder moves to a new occurrence. When no native receipt exists after a lost acknowledgement, the card remains unconfirmed for operator investigation.

## Compose with the one-time scheduling owner

`openOnceScheduleActions` in `src/actions/schedule-confirmation.mts` accepts the scheduling owner's `previewScheduleDraft`, `createOnceScheduleConfirmer` and native `confirmOnce` functions. Pass an authenticated owner session, the conversation ID, the trusted time zone and the allowed lateness. Call `propose` with the owner's existing structured timing intent. The returned card freezes the original preview and native lateness. Confirmation hands that card to the existing scoped confirmer. The result identifies the native scheduled occurrence. The adapter supports one-time, email-disabled drafts.

The standalone composition check accepts a clean checkout containing the scheduling owner's three public modules. It verifies the Git blob identities from owner commit `514709ccd8f9d9ee060288e97cdc8a6640e0ab87`, creates a temporary fixture project, and drives the native confirmation port. The invocation below assumes both checkouts have their locked dependencies installed.

```sh
node scripts/check-action-schedule-composition.mjs "$SCHEDULING_OWNER_CHECKOUT"
node --test test/action-confirmation-interrupt.test.mjs
```

The interruption drill kills a worker before its native write and after its native commit. A fresh CLI either keeps the unconfirmed state or reads the original transaction receipt. The one-time scheduling adapter also accepts an optional host `readReceipt(draft)` with the same identity requirements as `lookup`. An interrupted owner adapter without that proof remains unconfirmed.

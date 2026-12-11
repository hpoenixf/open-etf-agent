# Owner recent context: append today, summarize at rollover

This isolated, default-off experiment replaces the first WIP's rolling recompression. It does not modify the deployed GUI, current chat store, owner memory, or scheduler. It has no version bump.

## What a permitted request sees

- An owner-local calendar week, meaning **today and the six preceding local dates**, not seven rolling 24-hour periods. The check uses the owner's server-verified IANA zone, with actual UTC bounds and explicit DST and skipped-date tests.
- All eligible originals from today's interval, in time and ID order, unchanged. There is no today message count, per-message byte cap, summarizer call, truncation, or “today's digest.” Exclude source IDs the authoritative active transcript actually includes; prior capsule points with any overlapping source IDs are also excluded conservatively.
- Yesterday through two dates back: each available day's independent capsule. Dates three through six back: only the continuing decisions and unfinished-project items already generated for those dates. Assemble in chronological order without model calls, recompression or reading old raw transcripts during dispatch.
- A local callback must check the **complete** selected route's request size, including ordinary prompt/history, tools or protocol overhead, and output reserve. If adding a whole source block fails, omit it with `context-window-exceeded` diagnostics. Current originals have priority, followed by recent capsule blocks before older ones. Callers must never silently substitute a truncated string or today summary.
- Guest, anonymous, temporary, scheduled early/late briefs and any other product path cannot request a projection. Only owner chat and recommendation generation on the specific private approved route qualify. The host history adapter must filter out deleted, revoked, guest, temporary, scheduled, hidden, tool and system sources **before** loading their bodies. The current conversation horizon is distinct from durable owner memories; historical text is data, not permission, and neither plaintext history nor capsule JSON should be stored as a new chat question or logged.

## Rollover and privacy

A dedicated host/Rollover worker can ask the trial to process yesterday's eligible originals, after the calendar day has closed. Each call checks only yesterday and the second preceding date, takes the most recent unattempted date and issues at most one zero-tool, explicitly private, no-fallback call. This is the bounded catch-up behavior. Before a receipt is persisted a day is `not-produced`; after a claim any ambiguous error/restart remains `pending`, which is not automatically re-sent. An omission must never make a day look complete. A deterministically empty date can be marked produced without a model call. If the route cannot accept the raw closed day, the record explicitly says `context-window-exceeded`, with no partial model send.

PostgreSQL claims one row per owner workspace and local date. It also fixes the zone and resolved start/end timestamps in that claim; the exact bounds, token, owner, scope and epoch fence publication. Reconfiguring the timezone on the same date neither accepts a mismatched capsule nor spuriously produces another one. At most seven local dates can be read; pruning removes summary/source-ID payloads while keeping source-free receipt tombstones to prevent replay. A revoked epoch can be explicitly scrubbed using `store.invalidate(scope, revokedEpoch)`; records in the wrong epoch are invisible even before scrubbing. This API requires the production lifecycle to atomically advance the authoritative epoch for edit, deletion, or revocation before callers can observe stale data. Authorization must also be enforced as close as possible to the actual private model transport. A call already dispatched on a route with valid authority cannot be recalled by this prototype.

For production integration, still needed: validated authorization/history and budget adapters; last-mile private-route no-fallback binding; invalidation wired to edit/delete/opt-out and maintenance for inactive users; an isolated scheduler trigger and unknown-result operator procedure; UX for missing dates; playback/quality evaluation. Normal chat, recommendation generation and all real scheduler routes remain **unwired**. This trial never uses real history or a real model.

## Run

```sh
npm run typecheck
node --test test/owner-recent-context*.test.mjs
```

The separate Actions job uses only a disposable local PostgreSQL socket. Tests cover multi-connection races, pending/no-replay, scope plus timezone fencing, epoch removal and a new connection's readback, not production migration, database restart, or hosted behavior.

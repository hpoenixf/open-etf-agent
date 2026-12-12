# Confirming a Watch proposed on the homepage

The selector still semantically checks for overlap, using two model calls per
round. Recommendation generation runs from an independent host launcher,
never from the GUI or scheduled-report worker. A late confirmation does not
run an additional model, compare names, or treat a stale round as authoritative.

The public GUI Web host must supply a scoped recommendation adapter. Do not
install it for an anonymous or guest route. The browser acknowledgement carries
a receipt, not permission: Web verifies the same project's admitted chat with
the expected deterministic message ID, Run ID, and card prompt, or a saved
Watch with the expected ID and prompt. Only then can the store hide the card.
Initial request rejection, canceled task drafts and unconfirmed saves leave
the recommendation untouched.

The trusted worker receives `tick(signal, { readScheduleSnapshot })`. When
the current Watch adapter supports this check, the snapshot callback returns
`{scheduleSetHash,schedules}` from one database read. The host must build the
allowed, minimized schedule summaries and pass that **same snapshot's** hash
as `scheduleSetHash` on the context used for AI selection. Do not serialize
raw private project data or the hash into a provider request; the engine
uses the hash as server-only round metadata. A round with no trusted hash
cannot guard a creation.

The existing confirmed Watch creation at `POST /api/daily-watch` receives
`homeRecommendation:{batchId,id}` only for a homepage Watch action, plus the
same existing deterministic request ID. The owner-authenticated adapter
exposes `resolveSchedule`, which can use `createHomeScheduleLookup` to read
the persisted round and validate that the card was selected as a Watch.
The proposed Watch question remains the selected prompt so the original semantic check still applies. Never pass through a hash supplied by the browser. Base GUI composes this as
`home-recommendations-schedule` when the private host opts in **and** the
Watch adapter explicitly implements the guarded contract: mark
`supportsHomeScheduleGuard` and provide `scheduleSnapshot()`,
`replayHomeSchedule(input,options)`, and
`confirmHomeSchedule(input,expectedSnapshotHash,options)`. The base GUI does
not pass guard flags through the ordinary `save()` API of another adapter.

1. An already-written same-item receipt retains original exact retry behavior
   (even if the recommendation round has since expired).
2. For a new creation, apply the original confirmation/validation rules and
   compare the digest of the current Watch definitions with the stored
   digest under the same write lock/transaction used for insert. A change
   to any Watch can conservatively require inspection of the current list.
   Delivery history and ordinary scheduled runs are not definition changes.
3. Stale, evicted, or mismatched records return HTTP 409
   `HOME_SCHEDULE_RECOMMENDATION_STALE`. Do not consume the item or imply a
   Watch exists; prompt the user to inspect existing tasks or refresh.
4. A Watch adapter without the explicit guard remains unsupported and
   recommendation-originated confirmations fail closed (503
   `HOME_SCHEDULE_GUARD_UNAVAILABLE`). Unrelated Watch creation and
   homepage chat suggestions do not depend on this guard.

The standard GUI SQLite Watch implements the compare/insert in one
`BEGIN IMMEDIATE` transaction. Deployments that replace it with a separate
PostgreSQL Watch adapter must implement the equivalent in their native Watch
transaction and qualify that path separately before advertising the
capability. This does not claim atomicity across unrelated task systems, and
does not retrofit previously deployed browser clients that omit the
recommendation reference. Deploy the matching Web and client changes together.

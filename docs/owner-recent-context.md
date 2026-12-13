# Optional owner recent-conversation reference

This is an opt-in Workspace host capability, not a change to the default chat or a deployment. It does not scan old conversations, schedule model calls, configure a provider, or turn on a UI badge. The feature is independent of same-conversation pagination and durable memory.

## Behavior

- Use the owner's local calendar. Today's allowed messages are read as original text, in order, excluding turns already present in the active thread. No rewrite or truncation of today's text; if the whole block does not fit, omit it.
- A host can call `refreshOwnerRecap` once a day after rollover. The optional PostgreSQL store has an atomic once-per-owner/workspace/day claim. The refresh only considers the two most recent closed dates and produces no more than one compact capsule per call. The claim remains pending after an ambiguous result rather than retrying or overwriting. A missed day stays a gap unless the host explicitly catches up within that window.
- Send the prior two days' available capsules, plus continuing decisions or unfinished work from the preceding four days. Conversation execution reads those capsules, not old raw transcripts or previous generated summaries as summarization input. For a seven-date window, expire payloads and keep source-free markers to prevent replay.
- The ordinary source-free, freshly submitted Owner Web turn may receive a separate historical reference JSON block before its active turns, only on the already selected direct Responses route and on the first root reservation. The block is not a stored turn, durable memory, instruction, or authorization. Account appends, checkpoints and tool authority retain the ordinary contract. The optional hook is not called in a scheduled worker or on a resumed, public, or attachment turn.

## Integration boundary

A trusted host supplies `createOwnerRecentContext` to a split `web` Workspace, verifying both the HTTP owner's authority and the request's exact project and conversation before binding. It must derive active-turn exclusions and filter owner, visibility and deletion metadata **before** loading any historical body. It must guarantee that the private route and current epoch are still valid when queried immediately before dispatch. If the host cannot establish these conditions, do not install the hook.

A separate caller owns calendar triggering, explicit database provisioning, and model authority for rollover. Installation of the store and a loader for private histories are not automatic. Rotate the authoritative epoch on edit/deletion/revocation; old capsule data must immediately become invisible. Call `store.invalidate` on the previous epoch for payload removal. This library cannot recall an already-sent model request. Neither the capsule retention nor an application receipt is permission to retain another copy in raw logs.

Normal chat continues unchanged on expired or denied authorization, history-provider failure, or optional read timeout. Check the encoded request including tools and output settings on the same route before attaching any history. A projection candidate is not proof that a block was sent; a host UI would need an independently verified content-free receipt before displaying one.

## Evidence

- `test/owner-recent-context.test.mjs`: civil-time boundaries, today verbatim, budget/authority and no reprocessing.
- `test/owner-recent-context-pg.test.mjs`: disposable PostgreSQL including multi-connection claim, reconnect readback, ownership, epoch and expiry fences. It is skipped unless an explicit test DB is supplied.
- `test/owner-recent-context-http.test.mjs`: synthetic Owner Web with history on/off goes through actual Admission and the Responses encoder with a fake transport. Only the history policy and reference block differ; the normal history, reservation, tools and provider are otherwise identical. The test separately exercises a real local scheduled sweep with fake transport and checks it never reads or attaches human conversation history.

The synthetic comparison checks the request boundary and how a fixture differentiates the two arms. It does not measure live-model interference, relevance, cost, or production readiness. No live provider, deployment, real account data, or mail sending is included.

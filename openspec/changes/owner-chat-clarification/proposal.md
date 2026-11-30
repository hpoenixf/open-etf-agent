# Owner chat: continue the same research after clarification

## Problem

The research intent selector distinguishes research from deeper research, with
no selection projecting as direct. The ordinary-response protocol already
persists a question and adopts an explicitly submitted answer in the same run.
Owner chat does not expose that question and reply workflow in its HTTP/API
or renderer. Another message is not a substitute for the original reply.

## Scope

Expose a single pending ordinary clarification to the authorized owner. The
frontend shows the question after reload and submits a reply bound to the
original conversation, message, question and a stable response ID. The server
uses the existing conversation and session owners to record the receipt, then
resumes the original run through its normal worker/lease path. No parallel
persistence, new run, extra provider request before a response, or privilege
change. Direct and research remain distinct from research depth.

## Reuse and boundaries

Forward-port the existing ordinary-response design from `b48a6a8`; keep a
versioned, immutable per-Run opt-in, the existing question/receipt store,
and its original-Run adoption transaction. Do not change persisted
Project-wide capabilities or depend on the private answer-parts module.
Select the flag server-side for authenticated, eligible research chat only.
Guests, scheduled runs and explicit direct routes remain unaffected. Chart
selection is not a reason to ask or a prerequisite for a question; prove this
on both automatic and disabled chart routes. Keep mid-run evidence-route
correction as a separate follow-on rather than coupling it to the first
question-and-resume handoff.

Ask when a missing fact materially changes the answer and cannot be safely
inferred. Progress milestones, chart composition, and final publication keep
their current owners. A correction explicitly offered as a later turn is a
separate intent action; multiple answer-part publication, database migration,
and scheduled tasks are outside this change.

## Acceptance

- With a deterministic gateway, a question survives reload and restart.
- A valid reply is adopted into the same run; an identical retry is
  idempotent, and a changed body for the same response ID is rejected.
- An unmatched question, cross-chat ID, forged origin, guest request, or
  expired run cannot lead to work or adopt a response.
- A pending clarification does not occupy a worker slot or consume another
  acquisition round merely because the user is composing a reply.
- A self-contained Direct question must not ask or acquire evidence. A clear
  research question can acquire evidence and honor explicitly chosen depth.
- Validate the actual hosted browser after the public API tests exercise
  restart/readback; a unit result does not establish hosted behavior.

### Rollout constraints

- The optional question path can coexist with an already authorized direct
  Responses fallback on the same frozen owner Run. Never infer provider approval
  from the clarification flag; preserve same-provider call and reasoning identity
  during reply adoption and cold worker restart.
- No-question runs retain the original same-fence publication and terminal
  receipt checks. The opt-in or a delayed delivery observer cannot discard a
  committed body. Cancellation and unknown transport outcomes are unchanged.
- A reply receipt is not progress evidence. The GUI must distinguish a stored
  reply from an adopted reply; duplicate receipts cannot start a second worker.
  The original deadline still applies and an expired wait cannot be revived.

# Pressure-driven conversation context (v1.0.36 candidate)

This candidate adds a model-input projection for completed owner conversations.
It reuses the existing Conversation, Task, Publication, Session and Runtime
owners. It does not create another history store, change an old answer, or add
an execution-recovery engine. The existing Main tool-result compaction remains
in place.

## Enable through the existing Conversation CLI/API

The feature is explicit on a new message. Omit `historyCompaction` to retain the
existing bounded-followup behavior for old clients and tasks.

```json
{
  "messageId": "followup-9",
  "text": "Continue using CNY. Keep uncertainty and do not execute a trade.",
  "sourceManifestSha256": null,
  "historyCompaction": {},
  "authorization": {
    "providerApproved": true,
    "dataApproved": true,
    "costApproved": true
  }
}
```

```bash
node src/conversation-cli.mjs submit --project /path/to/project --conversation research --input /path/to/message.json
node src/conversation-cli.mjs work --project /path/to/project --conversation research --message followup-9
```

The equivalent exported API is `submitConversationMessage({...,
historyCompaction: {}})` from `src/conversation.mjs`. This uses the existing
explicit owner freeform project mode. Attached-document continuations, daily
research and the separately approved Gemini-public route keep their current
input contracts and reject this option. No GUI was added by this candidate.

Default policy, frozen with the message:

```json
{
  "triggerRatio": 0.8,
  "targetRatio": 0.65,
  "retainRecentTurns": 2,
  "excerptBytes": 640
}
```

`triggerRatio` is 0.5–1; `targetRatio` is 0.2 and below the trigger;
`retainRecentTurns` is 2–16; `excerptBytes` is 64–4096. These are measured UTF-8
request-byte policies, not model-token estimates. The request encoder includes
the actual selected tool definitions. A known raw limit and a known encoded
limit both apply. A provider context window is not guessed from its model name.

## Input and provenance contract

Submission enumerates the continuous eligible history in the same conversation
and configuration, with a maximum of 128 turns. It inspects one additional
candidate and rejects `CONVERSATION_CONTEXT_HISTORY_LIMIT` if that candidate is
also eligible; it never silently discards an older user constraint. An
attached-material turn, another authority
revision, an unfinished run or an unknown/partial effect forms a boundary.
Only clean completed publications are included. Each reference freezes:

| Field | Meaning |
| --- | --- |
| `messageId` / `runId` | Original Conversation and Run identities |
| `intentSha256` | Original immutable message fingerprint |
| `answerSha256` | Exact published answer bytes |
| `clarificationsSha256` (when present) | Ordered adopted clarification questions, exact replies, original IDs, hashes and adoption checkpoint hashes |
| `conversationId` / `configSha256` | Conversation and authority scope |
| `policy` | Explicit compaction policy for this task |

The Task stores these references, not another copy of the conversation. The
worker resolves them through the original read-only owners and rejects changed,
missing, incomplete or cross-configuration sources. The existing Session
definition binds the complete loaded history by SHA-256. The admitted history
packet is bounded at 1 MiB; over-limit packets are rejected explicitly rather
than silently cutting a user request.

For a completed Run that asked for clarification, the loader reads the original
Interaction owner. Only adopted receipts are selected. Each `clarifications`
entry keeps the full original `question` and reply `text`, plus `questionId`,
`callId`, `responseId`, `questionHash`, `responseHash` and `adoptionHash`. Original
option labels remain in the question even when the reply contains only an
option ID. The baseline `ask_response` contract accepts a question string; this
candidate does not add a new structured-choice protocol. Received-but-unadopted,
expired or unfinished responses cannot become adopted history. These source
identities and texts are bound by `clarificationsSha256` in the Task reference,
and by the complete history hash in the Session. There is no extra reply store.

Model assembly first reuses reversible result fitting. If the resulting request
is below the trigger, every selected question and answer is sent in full. At
pressure, the oldest completed assistant answers become deterministic verbatim
head/tail excerpts until the target is reached or no safe saving remains. All
historical user questions and adopted clarification questions/replies remain
exact, even if the final answer never repeated the reply. The two newest answers normally remain
complete; only an unresolved hard-cap overflow allows excerpting these already
completed answers too. Current tool messages are outside this history packet.

Each derived answer carries its source message/run/hash, exact Unicode-safe
`start`/`end` spans, citation-marker directory and source-ID directory. Numbered
citations, calculation markers and full PDF/WEB citation suffixes retain their
original per-turn scope. They are historical references, not new current
evidence or a capability grant. To inspect the original:

```bash
node src/conversation-cli.mjs read --project /path/to/project --conversation research --message original-message-id
```

The runtime stores a normal working-input checkpoint, with sanitized
`conversation_context` counts in its ordinary timeline. Original messages and
tool calls/results are not rewritten. A cold working-input read checks the
projection against the original history hash and reconstructible exact
excerpts; a forged summary is rejected.

## Provider-free projection CLI

For an explicitly selected approved or synthetic packet, the standalone CLI
returns the projected messages and byte observations without dispatching a
model, a tool or a summary process:

```bash
node --input-type=module -e "import {syntheticHistory} from './test/fixtures/conversation-context.mjs'; process.stdout.write(JSON.stringify(syntheticHistory()))" > /tmp/v136-context-packet.json
node src/conversation-context-cli.mjs project --input /tmp/v136-context-packet.json
```

Its input keys are `reference`, `turns`, `messages`, optional `tools`, and
optional `maxBytes`. `createConversationContext` checks the identities and
content hashes. `projectConversationContext` exposes the same algorithm to
trusted hosts; hosts supply `inputBudget.measure` from their real request
encoder when available. With unknown capacity it preserves full history and
reports `capacity-unknown`.

The returned observation reports before/after raw and encoded bytes separately,
compacted turn counts, use of recent-answer fallback, target attainment and
hard-cap fit. It contains no answer bodies. If mandatory questions, identifiers,
tool state or other uncompressible content still exceed capacity, the existing
hard admission rejects dispatch. It does not fit by losing a user constraint.

## Reproduce verification

Use Node 26.11.1 and the repository lockfile dependencies:

```bash
node --test test/conversation-context-compaction.test.mjs test/conversation-context-e2e.test.mjs test/owner-followups.test.mjs
```

The new end-to-end scenario submits real Conversation tasks through the CLI,
reads the original publications, executes the real Runtime and request encoder
against a deterministic synthetic HTTP transport, and reads an original answer
again in another process. It compares the same encoder before and after,
checks the exact user constraints and source hashes, verifies raw old intent
files are byte-identical, and confirms compaction adds no model request. It also
asks a real persisted clarification, adopts the submitted reply, and checks that
the next actual HTTP request still includes it after the old answer is
excerpted. The old Run snapshot remains unchanged. Core
tests additionally cover exact current tool-pair preservation, a pending call,
PDF/WEB identifiers, unknown capacity, impossible mandatory content and forged
cold summaries, option-label preservation, reply identity/content changes and
the 128/129-turn boundary.

The final focused run on Node 26.11.1 passed **14/14 tests**, with no skips. In the
synthetic eight-turn scenario the same production request encoder measured
**53,530 bytes before** and the actual dispatched body was **22,642 bytes after**
(57.70% smaller). Six older answers were excerpted. The Main Run consumed one
model request, and compaction consumed none. These are byte measurements for
that fixture, not a universal saving or a token/cost claim.

This candidate uses extractive summaries. It does not claim semantic-summary
quality, live provider quality or token savings. The real provider endpoint is
never called by these synthetic tests. Existing GUI behavior is unchanged and
no browser or hosted GUI acceptance is claimed. This is an independent WIP,
not a release or deployment.

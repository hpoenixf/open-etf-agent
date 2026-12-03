## Requirements

1. An explicit new Conversation message may freeze the identities of completed
   same-scope prior turns. Resolving a frozen reference must reread the original
   intent, publication and adopted clarification receipts and reject a changed,
   missing or unsettled source. The 129th continuous eligible turn must produce
   an explicit history limit, while an intervening scope/status boundary stops
   selection normally.
2. Below 80% of all known effective input budgets, the selected historical
   content is unchanged. Unknown capacity must not trigger a summary. The actual
   request encoder and tool schemas count; token windows must not be invented.
3. Under pressure, only completed assistant answer text may be excerpted.
   Original current and historical user text, original clarification questions
   and adopted reply text, citation/source IDs and current tool protocol remain
   exact. Reply identity, text and adoption hash are frozen in the reference.
   Summaries carry original IDs, hashes and spans.
4. Recent answers remain full when they fit after older history reduction.
   Hard-cap overflow may excerpt a recent completed answer; it cannot remove
   its question or change a current/pending tool message.
5. The original conversation/Run transcript is immutable. A working projection
   must validate on cold read against the admitted history binding. There is no
   new execution state machine, history store or background model dispatch.
6. No-gain or mandatory over-capacity outcomes are explicit. Final admission
   still rejects oversized inputs before reserving a model request.

## Acceptance mapping

| Requirement | Executable evidence |
| --- | --- |
| Same-scope references, unchanged originals, CLI, cold publication read | `test/conversation-context-e2e.test.mjs` |
| Short/unknown capacity, actual encoder, no fabricated capacity | `test/conversation-context-compaction.test.mjs` |
| Exact constraints, citations, PDF/WEB suffixes, pending/current tools | `test/conversation-context-compaction.test.mjs` |
| Recent-answer hard-cap fallback and mandatory oversized constraints | `test/conversation-context-compaction.test.mjs` |
| Forged projection rejection and original-content hash validation | `test/conversation-context-compaction.test.mjs` |
| Adopted clarification from original Run through next actual request | `test/conversation-context-e2e.test.mjs` |
| Reply identity/text binding, original option labels, 128/129-turn limit | `test/conversation-context-compaction.test.mjs` |
| Existing Main compaction and old Conversation behavior | `test/compaction.test.mjs`, `test/owner-followups.test.mjs`, `test/conversation.test.mjs` |

Synthetic transport validates the production assembly/encoder path, not a live
provider's answer quality. No hosted/browser, PostgreSQL or deployment claim is
made by this candidate.

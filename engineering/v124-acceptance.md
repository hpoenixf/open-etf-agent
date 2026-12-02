# v1.0.24 candidate — durable research delivery and safe restart

## Frozen scope (2026-12-02, Asia/Shanghai)

- Base commit: `7ecf21c8c3c0d6e069cd5cf2350e14f3feeaaa57`, published package `1.0.15`.
- Candidate branch: `wip/main-agent-v124-research-recovery`.
- Data: isolated temporary directories below `data/v124` or the test runner's temporary root. No owner data, live provider credentials, production scheduler or real recipients.
- Reuse: original `Session` fenced writer, `Runtime` checkpoints, `workRun`, shared `Admission`, source/result readers and final Publication. There is no second execution engine and no automatic replay of an unsettled provider or tool request.
- Upstream inspected: v1.0.17 `8ebe4581c5598de54029b44135e417420a323e84` (packaged PostgreSQL cold restart), v1.0.23 `359e19bf4b640c3e5610c570ece4ce68f8ac2808` (proved fallback boundaries). These remain separate candidates.

## Acceptance frozen before implementation

1. An explicitly admitted deep research run can search original sources, read selected PDF pages, publish durable ordered text/citation/chart parts, restart and finish through the existing finalizer.
2. Only committed parts are displayed. Each part has an immutable ordinal, call identity, content digest and chain predecessor. Once delivered, exact UTF-8 text, citations and chart payload bytes remain readable after stop, failure, cancellation and terminal readback.
3. Recovery classifies the original checkpoint into safe continuation, receipt reconciliation, unknown external outcome, already terminal or cancelled. Unknown model calls and external tools without a committed receipt are never secretly resent. There is no reset, refund or second debit for already reserved work.
4. Real subprocess tests stop a worker with `SIGKILL`, start a different process and cover a tool success before result checkpoint, the first committed part, a truncated model stream, repeated recovery and user cancellation. Assertions use bytes/hashes, sequence, provider/tool dispatch counts and original usage ledgers.
5. Source and chart facts in delivered parts are pinned to results already consumed by the original Run. A part cannot manufacture a source, silently replace a previous part, or change an already delivered chart.
6. A working CLI exposes submit/work/status/output/cancel for the same task identity. Offline synthetic demo requires no model credentials; the production-compatible path retains the existing trusted Project and gateway authorization contract.
7. Existing Session/Admission/terminal semantics remain valid. Shared interface regression is run once by the coordinator; this line runs only focused path tests and its build.

## File ownership and known conflicts

Owned additions: `src/research-delivery-parts.mjs`, `src/research-recovery.mjs`, `src/research-recovery-cli.mjs`, `src/research-recovery-demo.mjs`, `test/research-recovery*.test.mjs`, `test/fixtures/research-recovery-worker.mjs`, `docs/research-recovery.md`, `engineering/v124-*`.

Approved thin shared edits: `src/session.mjs`, `src/research-project.mjs`, and the coordinator-approved single delivery-category addition in `src/research-control-policy.mjs`. `src/runtime.mjs` and Admission remain unchanged. The mixed knowledge/PDF Project fix narrows the knowledge index to the original text catalog; the Runtime still receives the original text+PDF document allowlist. Existing v1.0.18 Session storage and v1.0.23 fallback changes are merge conflicts to review; their branches are never rewritten or imported as replacement implementations.

## Delivery boundary

Only ordinary, non-force pushes to this candidate WIP. No main push, merge, tag, Release or deployment. Test receipts include source digest, command, Node version, result and unverified items. Initial environment has Node 24.22.3, while the repository declares Node 26.8.1–26.x; qualification requires the supported toolchain and any interim Node 24 result is labelled accordingly.

## Merge gate

After combining the storage and fallback candidates, kill a real worker after a committed part and while a provider request is unknown, then reopen the same original Session and Admission stores. Verify immutable delivery bytes, one retained debit/ticket per original request, and zero implicit resends.

The merge must retain `send_answer_part` in the existing delivery policy category, and retain the text-only knowledge-index scope while the Runtime keeps its text+PDF scope. The optional delivery table belongs to Session's storage adapter when v1.0.18 is combined; it must not become a second lifecycle or independent budget.

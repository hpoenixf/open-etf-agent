# v1.0.26 candidate: private portfolio lifecycle

## Frozen baseline and ownership — 2026-12-02 Asia/Shanghai

Common main: `7ecf21c8c3c0d6e069cd5cf2350e14f3feeaaa57` (released v1.0.15). Inspected v1.0.14 `owner-portfolio-snapshot`, `owner-allocation`, `portfolio-look-through`, and its HTTP boundary. Existing calculations and owner-only authorization remain the read foundation. Existing v1.0.16–v1.0.23 WIP are independent; no upstream branch is changed.

Own `src/portfolio-ledger/`, `test/portfolio-ledger-*.test.mjs`, `fixtures/portfolio-ledger/`, `docs/portfolio-ledger.md`, and `engineering/v126-*`. No shared package/Runtime/Session/research CLI edits. Data lives outside the checkout. Only `wip/main-agent-v126-portfolio-ledger` may be pushed, without force. No main, merge, tag, Release, deployment, real portfolio or account data.

## Complete work package (planning estimate 16–24 hours; acceptance decides completion)

1. Inspect and freeze contracts, account/date/units/valuation semantics (2–3 h).
2. Implement private durable preflight, anomaly review, explicit version confirmation and historical readback (5–7 h).
3. Compose allocation, dated diff, overlapping-fund look-through and conversational read tools (4–6 h).
4. Exercise cold CLI processes, concurrent/duplicate import, out-of-order snapshots, missing NAV and denied identities (3–5 h).
5. Review evidence, package CLI and branch handoff (2–3 h).

## Frozen acceptance

- A local CLI preflights a private JSON input without making it current. It records an immutable content digest and all anomalies. Confirmation binds the reviewed digest and acknowledgements; no edit can change an already reviewed payload.
- Duplicate import/confirmation and competing processes produce one version. Imports on the same date create explicit revisions; an older date never replaces a newer current snapshot. All original revisions remain readable.
- Each value identifies shares, statement value in integer cents, NAV, NAV date and holdings date separately. Missing NAV remains unknown. No double-counting overlapping funds; undated disclosures fail, and future disclosures are never used for historical queries. Undisclosed and unmapped coverage remain visible.
- Reconciliation is exact for complete known values; incomplete values are visibly incomplete, never normalized into a complete portfolio. Valuation changes and share changes reconcile to the observed statement delta, with unexplained residual stated separately. A share change is not proof of a trade or cash flow.
- Reads and tool queries require a host-resolved owner/workspace before touching the store. Guest, spoofed owner and another owner cannot read. CLI trust is the local OS owner of private files, never a role flag. The conversational surface is read-only and citations name immutable versions and row identities.
- Run user paths in fresh processes with a synthetic multi-account ledger, disordered dates, duplicate confirmations, missing NAV, partial disclosures and overlapping funds. Preserve exact totals, old reads and source hashes across restart.

## Merge gate

Bind the read tools to the real authenticated owner/workspace, then verify a historical query and a denied visitor against the selected persistent storage. This candidate does not claim private GUI integration or a production migration.

## Initial status

Contract frozen; implementation and candidate acceptance not yet run. Main engine requires Node >=26.8.1 <27. The shared dependency installation is locked; runtime qualification will record the actual version.

## Verified checkpoint — 2026-12-02

Node v26.11.1: `node --test test/portfolio-ledger-*.test.mjs` passed 16/16, zero failed, zero skipped. The run includes new OS processes and eight competing import confirmations against a real local SQLite store, plus cold reads, date disorder, source-preserving revisions, missing NAV/value, original look-through composition and authorization before I/O. Source file hashes and output digest are in `engineering/v126-receipt.safe.json`. Synthetic inputs only; no model or real account calls. Combined package/host integration remains an independent gate.

## Independent review and final focused acceptance

The initial 16-check checkpoint is preserved above and in its original commit. Independent review found two additional valid counterexamples: incomplete scopes with identical known row sets could imply a complete total, and extreme acknowledged NAV residuals could overflow aggregate safe integers. Both are now rejected or kept explicitly partial. A fresh cold-start concurrency rerun also exposed SQLite journal-mode `database is locked` (one failure before business logic); an eight-process probe reproduced it. Initialization now retries only idempotent local schema/journal setup for a bounded five seconds; confirmation/external effects are not replayed. The expanded single run passed **18/18, zero failures/skips**, including eight simultaneous first opens and their independent reviewed drafts.

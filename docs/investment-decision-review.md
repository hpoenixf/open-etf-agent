# E — Frozen investment-decision review (WIP)

Only a **user-confirmed investment research decision intent** enters this ledger. It is neither a trade journal nor a generic project tracker. `confirm` requires a verified existing research output identifier and SHA256 and an explicit user approval. Each immutable decision snapshots the original thesis, assumptions, alternatives, cited evidence, change-mind trigger and next review date. Its `intent` describes what was considered, not what was executed; `executionStatus` is always `not-executed`.

`review` records a new immutable event with evidence confirmed by the **existing original evidence reader**. The Host evidence verifier must attest the **frozen historical decision, observed outcome, each premise status, and original source proofs together**; proving that a page exists is insufficient. It compares outcome and the status of each frozen original premise: `judgement-wrong` only when assumptions remain unchanged and the expected result did not occur; `premise-changed` when any original assumption is verified as changed; otherwise `undetermined` if evidence is insufficient. Each `eventId` can be delivered repeatedly but cannot carry different content; cold readers get the exact original and review snapshots.

```sh
node src/investment-decision-review-cli.mjs confirm --store /tmp/decisions --file decision.json --saved-report saved-report.json --approve yes
node src/investment-decision-review-cli.mjs inspect --store /tmp/decisions --id research-001
node src/investment-decision-review-cli.mjs inspect-review --store /tmp/decisions --id research-001 --event filing-q4
node --test test/investment-decision-review.test.mjs
```

The CLI's `--saved-report` check binds an exact local JSON file hash, and `--evidence-approval verified-by-original-reader` is **operator/test-only**; it is not a remote attestation. A hosted/API adapter must bind both proof callbacks to the existing saved research output and original page reader under the authenticated owner scope. No live trading or private holdings are accessed.

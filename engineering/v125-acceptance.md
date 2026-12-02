# v1.0.25 candidate: reproducible financial reports

Status: acceptance frozen before implementation; functional acceptance complete with the native-download environment limit recorded below. Independent WIP only; no release or deployment.

## Baseline and ownership

- Main: `7ecf21c8c3c0d6e069cd5cf2350e14f3feeaaa57` (v1.0.15 candidate).
- Pinned dependencies: v1.0.20 `aeaeca0ba9664c813911ff72fd614c4028e9995f`; v1.0.21 `350ffa1560dd2e2dda479f5ec7afb2fb31f75719` and `3379da3afc07aba3c6f1e16bb637305779e77dbb`. Cherry-picked without conflict; original commits remain the review authority.
- Branch: `wip/main-agent-v125-financial-report`; worktree and data directory are separate from other candidates.
- Owned additions: `src/financial-report-*.mjs`, `test/financial-report-*.test.mjs`, `fixtures/financial-report/`, `scripts/financial-report-*.mjs`, `docs/financial-report.md`, `engineering/v125-*`.
- Shared files: only the pinned dependency changes above. No additional edits to `research-cli.mjs`, `package.json`, PDF parsing/downloading, chart or calculation owners.

## Complete user path

Select official announcements from an explicit catalog; admit local originals or existing material/linked-reader receipts; read particular physical PDF pages; select exact numeric evidence and its units, accounting basis, scope, period and notes; compile an immutable metric dataset; compare compatible periods; generate prose, ordered chart specifications and offline report files from the same dataset; follow each metric or computation to its original page; reopen the evidence lock in a new process and reproduce the output without network or model calls.

No new downloader or PDF parser. Reuse `project-sources`, `research-materials`/v120 current knowledge, v121 original-read outcomes and linked PDF owner. Reuse the chart evidence/compiler and deterministic change calculator. File hashes establish identity and reproducibility, not publisher authenticity or semantic verification.

## Frozen acceptance

1. Four actual official disclosures: Apple FY2024/FY2025 Q4 and NVIDIA FY2024/FY2025 Q4. Record URLs, SHA-256, source/physical page and commands; copyrighted originals remain in isolated data, outside Git. If original bytes cannot be obtained, explicitly leave this gate unverified.
2. Original synthetic PDF fixtures under MIT: scanned page (no text), table continued on the next page, accounting-basis changes and missing data. Scanned evidence is unavailable unless an independently reviewed extraction is explicitly supplied; no invented values or implied OCR capability.
3. Report, chart values and calculation operands refer to the same locked dataset IDs. Charts follow section order. A changed input, locked object or calculated output is rejected or produces a distinct lock identity.
4. Normalize only supported explicit units. Do not implicitly convert currencies, quarter/year windows, GAAP/non-GAAP or incompatible scopes. Any adjustment needs its own locked evidence and declared formula; incompatible comparisons have null results and stated reasons.
5. Evidence selectors resolve to actual PDF text/cells. Ambiguous/missing values remain null; numbers cannot be supplied separately and silently accepted as extracted evidence.
6. New-process offline recomputation reproduces byte-identical dataset, report and charts from the sealed original/extraction/selection records. Reopening never reparses historical originals or fetches a URL.
7. CLI covers discovery, import, page read, extraction/lock, report, verification and trace. Failures are visible nonzero exits with stable codes; no private GUI or real account data.
8. Tests exercise the CLI user path and negative cases, not just helper functions. Pin the exact candidate, commands and receipts. Only push this WIP, never force push/main/tags/releases/deployments.

## Risks and merge gate

- Dependency cherry-picks overlap `research-cli.mjs` and PDF owners with the .20/.21 candidates; integrations must preserve upstream identities and avoid applying those commits twice.
- Uploaded/material PDF limits are narrower than linked PDFs. Use the established linked-reader contract for larger originals; do not silently enlarge global limits.
- Accounting interpretation is an explicit reviewer selection, not model-certified truth. Preserve metadata and evidence supporting the selected unit, basis and reporting period.
- Required merge check: on the final combined .20/.21 heads, run the financial CLI cold import -> locked evidence -> report -> offline verify path and confirm the original-read outcomes and material page identities still bind exactly.

## Work packages (estimated 16–24 hours, deliver when accepted)

1. Baseline/dependency/contract review and fixture evidence: 3–4 h.
2. Multi-document evidence locking, extraction and trace: 4–6 h.
3. Units/basis/comparison and shared chart/report compilation: 4–5 h.
4. CLI cold-path, failures, real source validation and documentation: 4–6 h.
5. Candidate handoff and merge-boundary review: 1–3 h.

Actual completion depends on evidence, not elapsed time; no time padding.

## Acceptance outcome

- Full CLI cold path: 14/14 tests pass on Node 26.11.1. Covers real PDF parsing, original-page reads, extraction, explicit adjustments, ordered charts, supporting-operand links, receipt tampering and new-process offline replay.
- Four formal issuer disclosures actually obtained and admitted: Apple FY2024/FY2025 (4 physical pages each), NVIDIA FY2024/FY2025 (10 physical pages each). These are issuer earnings disclosures containing annual financial results, not a claim of audited annual-report verification.
- Actual report: 11 metrics, 6 comparisons, 4 charts; the original-source hashes, exact physical-page selections and artifact receipts are in `v125-verification.json`. All 23 bundle members including the manifest reproduced byte for byte in a new process with network/parser/worker calls blocked.
- Synthetic report: two fictional companies × two periods and an image-only scan, covering cross-page headers, missing values, unit changes, explicitly reconciled accounting bases and incompatible comparisons. All original synthetic fixtures are MIT-distributable.
- The existing parser returns some NVIDIA pages as one glyph per text item. A bounded, explicit numeric glyph-span selector now preserves the original items, rejects truncated numeric spans, and leaves the locked page unchanged. No parser fork was introduced.
- Environment limit: existing controlled native acquisition returned `WEB_DNS_UNAVAILABLE` / `WEB_PLATFORM_DNS_INVALID`. Formal originals were retained through the configured host transport and explicitly admitted with `retained-public-pdf@1` receipts. Native successful acquisition remains unverified here.
- Not supplied: OCR, semantic accounting certification, private GUI, production integration or deployment. Missing scan values remain null.

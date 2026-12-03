# 1.0.37 financial verification handoff

Common baseline: `7f2c9676e4505493617a1d62719f165d14b841f3`. Independent branch: `wip/main-agent-v137-financial-verification`.

## Delivered

Standalone `financial-verify-cli.mjs` (`cells`, `verify`), read-only Project source adapter, scoped linked-PDF adapter, exact decimal claim checker, native synthetic statement and reproducible demo. Existing source manifests and original typed tables supply all source values. No duplicate history/evidence store, new runtime dependency, GUI, real issuer data, credentials or raw logs.

## Commands

```sh
npm ci
node --test test/financial-claim-verification.test.mjs test/financial-claim-verification-e2e.test.mjs
node scripts/verify-financial-claims-demo.mjs
```

Use the package-declared Node 26.x runtime. The demo prints exact command arrays with its generated `--project`, `--manifest`, and `--claims` arguments.

## Actual verification

11/11 focused tests passed on Node 26.11.1: 10 core tests plus one end-to-end scenario. The same synthetic report yields 8 claim results: 5 verified, 2 mismatches (unit scale and quarter), 1 unverified missing page. All 3 chart points are separately verified. Fresh CLI processes return identical verification hashes and results. Existing saved report content and all Project file hashes remain identical. Tampered retained snapshot bytes are rejected by the existing source reader.

## Not covered

No real issuer retrieval, model judgment, OCR/visual inspection, private GUI, or live linked-PDF owner integration. The linked adapter's exact reference/current-call delegation has a synthetic contract test. Compound multi-document statements require an explicit future issuer/restatement binding. Unsupported periods/units and ambiguous negative growth stay unverified. This candidate does not assert whole-answer numerical or financial correctness.

Only this WIP is eligible for non-force push. No merge, tag, release or deployment is authorized by this handoff.

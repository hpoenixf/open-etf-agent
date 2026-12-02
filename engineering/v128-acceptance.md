# v1.0.28 candidate: reproducible release quality decisions

## Frozen baseline and ownership — 2026-12-02 Asia/Shanghai

Common main: `7ecf21c8c3c0d6e069cd5cf2350e14f3feeaaa57` (released v1.0.15). Reuse v1.0.22 offline replay at `bb4d0b88298d6234878def0bbc736a77fcc5844a`, applied unchanged as dependency commit `291faac`. Its fixture replay is authoritative for report/citation/chart/tool artifact checks. No alternative replay engine.

Own `src/release-quality/`, `test/release-quality-*.test.mjs`, `fixtures/release-quality/`, `docs/release-quality.md`, and `engineering/v128-*`. No shared package/Runtime/Session edits. Only `wip/main-agent-v128-release-quality` may be pushed without force. Produce decisions and evidence only; never publish or deploy.

## Complete work package (planning estimate 16–24 hours; acceptance decides completion)

1. Inspect replay and freeze artifact, sample and policy identity contracts (2–3 h).
2. Lock baseline/candidate source/build/input manifests and all per-case evidence (4–6 h).
3. Run deterministic layered checks, classify failures and compare regressions (5–7 h).
4. Exercise clean and deliberately corrupted historical/synthetic runs, cold replay and CLI paths (3–5 h).
5. Publish auditable decision receipts and independent merge handoff (2–3 h).

## Frozen acceptance

- Lock a baseline and candidate independently: commit/tree/build hashes, actual test command, immutable test input, dataset policy, raw saved run artifacts. Recompute hashes; reject tampered or contaminated identity rather than trusting a success flag.
- Reuse original offline evaluation on every input. Keep the frozen full denominator, with absent, failed or invalid cases explicitly represented. Save evidence per case and per layer.
- Distinguish runtime failure, explicitly declared expected degradation, semantic/content differences, and sample/data contamination. A known degradation cannot excuse an unrelated runtime fault or an unapproved missing artifact.
- Compare the exact same sample IDs/input hashes and frozen policy. A planted regression blocks release. A predeclared valid degradation does not. Content changes do not silently become runtime failures, nor count as content quality approval.
- Same locked inputs yield byte-identical decisions and case evidence in independent output directories/cold processes. Every finding points back to its input, build digest, replay facts and command.
- Test honest success, runtime failure, expected degradation, altered body/citation/chart, missing cases, duplicate IDs, policy changes, command/build/input tampering and a changed semantic body with otherwise valid evidence.

## Merge gate

Run this gate against the release owner's exact assembled build and locked representative run bundle. A pass is a reviewable offline decision, never automatic permission to merge or deploy.

## Initial status

Dependency cherry-pick completed without conflict. New lifecycle implementation and candidate acceptance pending.

## Complete focused acceptance and independent review

Implemented CLI capture → exact committed-build binding → immutable lock → original offline replay → layered per-case evidence → comparison → pass/block/review. Final Node v26.11.1 `node --test --test-concurrency=1 test/release-quality-lifecycle.test.mjs`: **12 passed / 0 failed / 0 skipped**, approximately 25.1 seconds. The suite captures the real original CLI once from a fixed checkout and reuses that cohort for the fault drills. Repeated cold evaluation produces identical evidence bytes. Runtime timeout, missing sample, observable contamination, chart corruption, policy/build/command/lock mismatch block as required; the exact approved source gap does not.

Independent review identified two real false-pass paths in the first implementation: a source-gap exception could hide an unrelated chart loss or body-review requirement, and the first sources heading could hide later body differences. Both were corrected and reproduced with real locked artifacts in dedicated counterexamples. Source/test hashes and the final output digest are in `v128-receipt.safe.json`. No live model, automatic release or deployment was attempted. The public replay cohort remains four fixed synthetic cases, explicitly separate from live-model release qualification.

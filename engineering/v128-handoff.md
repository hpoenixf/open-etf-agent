# v1.0.28 candidate handoff

Branch: `wip/main-agent-v128-release-quality`. Common base: `7ecf21c8c3c0d6e069cd5cf2350e14f3feeaaa57`; original replay dependency: `bb4d0b88298d6234878def0bbc736a77fcc5844a`.

Entry: `node src/release-quality/cli.mjs help`, or `node dist/src/release-quality/cli.mjs` after build. `docs/release-quality.md` provides the exact source/build/capture/lock/policy/evaluate path. A default policy is in `fixtures/release-quality/policy.json`. Save actual returned lock IDs and keep the same reviewed policy on both sides.

Outputs: byte-reproducible `decision.json`, Markdown report, one evidence JSON per fixed case, original normalized baseline/candidate replay and comparison. Each item traces to input, source commit/tree, exact build digest and captured test command. Missing or failed cases remain in denominator 4. Runtime failures, precise expected degradations, valid content differences and observable data/sample contamination are separate. Expected degradation cannot waive unrelated dimensions. The tool emits pass/block/review and never releases.

Verification: Node 26.11.1, `node --test --test-concurrency=1 test/release-quality-lifecycle.test.mjs`, final 12/12 pass, zero failures/skips. The source/test hashes are in `engineering/v128-receipt.safe.json`. The suite executes the original public CLI and uses original artifact replay; it is not a handcrafted success-summary fixture.

Unverified: real-model/financial semantic quality, private or arbitrary cohorts, hosted GUI, actual deployment. Imported historical receipts state their operator provenance rather than independently proving historical execution. Observable contamination checks do not claim to detect hidden training leakage.

Required merge check: run this exact gate on the release owner's assembled committed build and frozen representative baseline, retaining every case and original evidence. A pass grants no merge/deployment authority.

Coordinator completion: the fixed five-candidate composition was built, captured and locked, then compared to the original frozen replay baseline. Its four-case public result is PASS 4/4. `v124-v128-composition/README.md` records the fixed input SHAs, shared research/financial/scheduling paths, command receipts, per-case quality evidence and remaining integration boundaries. This handoff follow-up changes engineering evidence only; the qualified executable .28 files are unchanged.

Only this WIP is authorized for non-force backup; no main, merge, tag, Release or deployment.

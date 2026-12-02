# Reproducible release quality decisions

This v1.0.28 candidate builds on the fixed v1.0.22 offline replay. It connects a real public CLI execution, the committed native ESM build, immutable inputs and artifacts, per-case replay evidence and a reviewable release decision. It does not merge, tag, publish, deploy, run live models, or certify investment-answer quality.

The supported public cohort is the existing four-case synthetic `document-compare` dataset. Its denominator stays four for missing runs, failures, unavailable artifacts and invalid inputs. This is the original replay contract, not a claimed replacement for the private evaluation workbench, arbitrary company datasets or a 10-task live-model release qualification. An additional cohort needs its own original replay adapter and explicit contract.

## A complete operator path

Use Node 26.11.1 and locked dependencies. Commit the intended source in each independent checkout before building. `fingerprintBuild` compares every shipped file and its exact Git blob to that fixed commit, checks that the file set is complete, and binds the dependency lock. Uncommitted or mismatched build contents cannot masquerade as the declared commit.

The reviewed support-asset contract includes the original embedding worker and portfolio preview, the v1.0.18 PostgreSQL runtime migration, and the optional ordered-research-delivery migration when it exists in the fixed source. Historical commits without a migration remain supported. A tracked migration is mandatory in that build and participates in the same exact-byte and lock checks as executable code. Missing, modified or unreviewed additional SQL files fail qualification.

```sh
node scripts/build.mjs
node src/release-quality/cli.mjs policy
node src/release-quality/cli.mjs capture --source /checkouts/baseline --build /checkouts/baseline/dist --out /private/base-capture
node src/release-quality/cli.mjs capture --source /checkouts/candidate --build /checkouts/candidate/dist --out /private/candidate-capture
node src/release-quality/cli.mjs lock --source /checkouts/baseline --build /checkouts/baseline/dist --capture /private/base-capture --policy /private/frozen-policy.json --out /private/base-lock
node src/release-quality/cli.mjs lock --source /checkouts/candidate --build /checkouts/candidate/dist --capture /private/candidate-capture --policy /private/frozen-policy.json --out /private/candidate-lock
node src/release-quality/cli.mjs evaluate --baseline /private/base-lock --baseline-id quality-lock:BASE_SHA --candidate /private/candidate-lock --candidate-id quality-lock:CANDIDATE_SHA --out /private/decision
```

The `policy` command prints `{policy,cohort}`. Save only its `policy` object to `frozen-policy.json` before locking either side. Use the **actual returned** lock IDs in the last command; they are independent trust anchors and should be retained outside the lock directory. Output directories must be new, with an existing ordinary parent. The capture command invokes only the existing public synthetic CLI and records its exact parameterized command, Node version, exit code and stdout/stderr hashes. Build fingerprints are checked both before and after execution. It does not execute arbitrary commands supplied in an input file.

`lock` includes shipped code/fixtures, the canonical input, full original saved run artifacts, execution receipt, policy and case input identities. Its SHA covers the complete manifest; the manifest covers every file. Unknown additional files, missing files, symlinks and changed bytes fail integrity. Relocation replaces absolute run directory locations with validated Run IDs under the lock's explicit artifact root. Source identity, original receipt identities and raw-recording digest are retained. Historical fixture receipts may be imported with an explicit `imported-historical-fixture` origin; that label is operator provenance, not independent proof that the historical command executed. Synthetic fault injections require a declared reason and original recording hash.

`evaluate` is offline: no model, subprocess or network access is needed after locking. Two evaluations of the same locked inputs in independent directories produce byte-identical `decision.json`, per-case evidence, comparison, normalized replays and Markdown report. `verify --lock DIR --id ID` separately checks a lock. A release owner should retain the returned IDs together with the chosen source/build pins; recomputing an ID after editing a package creates a different input, not a repair of the old one.

## Layers and decisions

| Layer | Checked facts | Effect |
| --- | --- | --- |
| Identity and input | Build-to-commit blobs, complete file set, fixed lock IDs, common policy/cohort, original case questions/reference fixtures, duplicate or reused IDs, declared contamination | Blocks on mismatch; all cases stay in the denominator |
| Runtime | Original recorded completion/failure and replay runtime categories | Runtime failures block and cannot be waived as expected degradation |
| Artifacts and evidence | Original v1.0.22 body bytes, source-page identities, body/citation binding, chart objects and tool-result accounting | Unapproved regression blocks |
| Expected degradation | Case ID and input SHA, precise allowed kind, reason and approval reference in the same frozen policy for both sides | Only the declared dimension may be waived |
| Content | Hash of the verified report body before the final generated source appendix | Changed valid content requires review by default; it is not a Runtime failure |

The decision is `pass`, `block`, or `review`; CLI exits are 0, 1, and 3 respectively. Invalid command/input operations exit 2. Every case links its original input identity, baseline/candidate build hashes, captured commands, replay observations and classification. `automaticRelease` is always false and `semanticQuality` remains `unreviewed`. A pass is a bounded offline runtime/artifact decision on this cohort.

Expected degradation currently supports a missing source citation and an intentionally omitted optional chart. It requires an exact case/input match plus a reason and approval reference. A missing-evidence exception does not excuse losing another chart, an invalid body, tool-result faults or changed model content. An optional-chart exception only covers the chart dimension. Body differences still require review unless the **shared** policy explicitly selects `contentChanges: "record"`. Classification counters can overlap: an expected source gap and a changed body are separate facts in the same case.

The policy identity must be equal on baseline and candidate. Adding a candidate-only exception is input contamination, even if the new policy is individually well formed. The reference-data checks detect observable sample identity changes and explicitly declared contamination; they do not claim to discover undisclosed model training leakage or prove every real-world data source independent.

## Evidence and verification

Run `node --test --test-concurrency=1 test/release-quality-lifecycle.test.mjs`. The suite builds a fixed checkout and captures the real public CLI once, then reuses that original baseline for isolated fault drills. It checks cold-process determinism, original replay integration, missing cases, Runtime timeout, altered questions/references, reused Run IDs, valid/invalid degradations, chart corruption/loss, valid body changes, repeated source headings, policy changes, build changes and lock mutation. It does not rerun unrelated candidates' synthetic foundations.

After build, the packaged entry is `node dist/src/release-quality/cli.mjs`. `engineering/v128-acceptance.md` and the safe receipt record the actual source hashes and current result. Original failed probes and subsequent fixes remain in the development history. Before merge, run the gate against the release owner's exact assembled candidate build and locked representative baseline. Broader financial quality, private adapters, live model qualification and deployment are independent gates.

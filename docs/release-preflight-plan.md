# Freeze the next release's ten questions


## Release branch workflow

1. Cut `release/<version>` from the reviewed scope, for example `release/1.4.3`. Keep unrelated development on `main`.
2. Finish and test fixes on the release branch. Freeze the exact branch HEAD as the Stage candidate. Its push starts the read-only `Verify` workflow (version/documentation alignment, formatting, lint, native build and runtime shards) and, for changes covered by the Compose path filters, the image tryout. Before any model call, confirm successful applicable runs for the exact SHA and the `release/<version>` ref, not a PR merge simulation or another candidate. A missing, cancelled or failed required check is not a pass. Prepare an independent PostgreSQL project and the frozen 3+3+4 batch, checking the installed preflight tool and that no case is reserved. [Rehearse the exact projected cases](#required-provider-free-rehearsal-before-stage-launch) before arming Stage. Do not make authenticated provider requests during preflight. If the candidate changes, preserve old answers and qualify only the new, explicitly bound candidate. Do not substitute `main` for it.
3. Open a publication-only PR into the release branch with `publish`, `version`, `notes`, and the Stage-tested `candidateSha` in `.github/release.json`. Update only the two bilingual recent-release lists to name the new release, and keep the tested candidate at the target tip until the owner merges. The publisher runs the existing qualification workflows and requires all other bytes, including the rest of both READMEs, to match the tested first parent.
4. Verify the public GitHub Release and its immutable tag. Only then merge the release branch back into `main` (preserve its ancestry and concurrent main changes). The main workflow verifies the published tag is in the back-merge and does not publish it again.

先切 `release/版本号`，在该分支修复、验收并发布。核对正式 Release 和 tag 后再合回 `main`，保留 `main` 同期改动。回合不会重复发版。

This first slice of [#499](https://github.com/hpoenixf/fundlix/issues/499) builds or verifies a **local, offline planning artifact**. It does not run Fundlix, score an answer, authenticate GitHub PR/Issue links, gate publication, or change the existing publisher's opt-in schema. A verified plan is not release qualification.

## Inputs and commands

Use the previous official stable tag and the candidate's full commit from a complete local Fundlix checkout. For Eval use the public [pinned source](https://github.com/hpoenixf/fundlix-eval/tree/5d5c7f2f83ba06f8aa537e71c360c398e110284a), already available locally. Both selector module files are byte-pinned and only that verified code is loaded. No dependencies or network are needed by this tool.

The request uses `fundlix-release-preflight-request@2` and these fields:

| Field                                    | Required value                                                                                                                                                                                                                      |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version`, `previousTag`, `candidateSha` | Proposed stable version, previous `vX.Y.Z` tag, and full candidate SHA. The baseline's package must match its tag. The candidate package may still carry the baseline version, or already carry the proposed version.               |
| `poolVersion`, `seed`, `poolCaseIds`     | Versioned public pool label, a seed committed before dispatch, and at least three eligible distinct IDs. Exclude the fixed and change cases.                                                                                        |
| `changes`                                | Exactly four distinct objects with `caseId`, full first-parent `commit`, repo-relative changed `path`, and a concise observable `assertion`. A path must be changed by the specified commit and still appear in the final net diff. |

The casebook uses the public Eval casebook schema. Every eligible case uses rubric v2's single optional terminal Chinese full stop. The same three fundamentals (`lantern-envelope`, `asof-stale`, `missing-holdings`) must keep their pinned public v2 IDs, prompt contents and rubric contents. The three pool draws use Eval's existing deterministic selection, not a new randomizer.

```sh
# Use absolute paths; PLAN must not already exist.
(umask 077; set -C; node scripts/release-preflight-plan.mjs build \
  "$FUNDLIX_CHECKOUT" "$PINNED_EVAL_CHECKOUT" "$REQUEST" "$CASEBOOK" > "$PLAN")
node scripts/release-preflight-plan.mjs verify \
  "$FUNDLIX_CHECKOUT" "$PINNED_EVAL_CHECKOUT" "$REQUEST" "$CASEBOOK" "$PLAN"
```

The plan binds the previous tag and its commit, candidate commit/tree, exact casebook bytes, deterministic draw, and ten IDs with question/rubric hashes. Review and retain it before dispatch; the tool cannot prove when someone froze it. Do not replace a failed case, change the seed after seeing answers, or treat this tool as authority to call a provider. Plan metadata fixes Astra, one request per case, and the existing per-version ceiling.

The previous stable tag normally appears directly in bounded first-parent history. A back-merge can act as a baseline only when it has exactly two parents and its second parent is the exact previous stable tag. An identical tree adds no release changes. When concurrent main work makes the trees differ, the tool verifies the committed tree path by path against the only conflict-free three-way result from the unique common base on main's bounded first-parent chain. It permits disjoint or identical changes, keeps the original main commits for PR attribution, and excludes the mechanical back-merge. Divergent edits to the same path, missing or ambiguous ancestry, and a result that differs from the committed tree fail closed. Neither path lookup nor this proof replaces exact candidate checks.

A path/commit check demonstrates traceability, not that the test assertion captures the change's behavior. The reviewer still checks the roadmap, actual behavior, and the separately verified PR/Issue index. Changes that land through squash/merge are bound to their actual first-parent commit, not a side-branch SHA. Do not conflate this `fundlix-release-preflight-plan@2` artifact with the publisher's existing fixed `fundlix-eval-release-plan@1` gate.

## Prepare an opt-in native Eval batch

After freezing the plan, use the **same full question bank bytes** to prepare a new private batch. The tool re-verifies the plan and each case prompt and rubric, then copies only its selected cases in plan order. `tasks.casebookSha256` is the digest of the projected `release-casebook.json`, not of the complete source bank. It also creates the pre-bound `manifest.json`, question files and an empty `reports/` directory. The manifest appears last; this command never submits a question or grades anything.

```sh
node scripts/release-preflight-plan.mjs prepare-native \
  "$FUNDLIX_CHECKOUT" "$PINNED_EVAL_CHECKOUT" "$REQUEST" "$CASEBOOK" "$PLAN" \
  "$NEW_PRIVATE_BATCH" "$UNIQUE_RUN_PREFIX"
node "$OBSERVER_CHECKOUT/integrations/observe.mjs" once "$NEW_PRIVATE_BATCH" \
  --casebook release-casebook.json
```

Use an observer build supporting `--casebook` ([Eval #49](https://github.com/hpoenixf/fundlix-eval/pull/49)); substitute `watch` for `once` to score originals as they arrive. With the [opt-in CLI handoff](https://github.com/hpoenixf/fundlix/pull/500), the operator can add `--eval-batch "$NEW_PRIVATE_BATCH"` to an already authorized submission or to `run report` when reading back that same Run. Use only each task's original `runId` and verbatim question file. Do not resubmit a question to fill in a report. The observer's answer verification and offline score do not read provider billing or change the ten-case denominator. No commands here grant spending, permit file sharing, operate on archived batches, or change the fixed-casebook publisher gate.

## Provider-free verification

```sh
node --test test/release-preflight-plan.test.mjs
FUNDLIX_PREFLIGHT_TEST_EVAL="$PINNED_EVAL_CHECKOUT" \
  node --test test/release-preflight-plan.test.mjs
```

The second command additionally exercises generation and byte-identical verification through the CLI with officially pinned Eval bytes and local synthetic Git/data fixtures. The Eval checkout supplies its public `examples/native/v1.4-cli-cases-v2.json` example for those tests. To also exercise the producer and observer against one synthetic report, point `FUNDLIX_PREFLIGHT_TEST_HANDOFF` at the reviewed CLI `eval-handoff.mts` and `FUNDLIX_PREFLIGHT_TEST_OBSERVER` at a reviewed Eval `integrations/observe.mjs` with `--casebook` enabled. These optional tests do not call the answering model.

## Required provider-free rehearsal before Stage launch

`release-preflight-rehearse.mjs` runs the exact projected ten with the pinned public Evaluator and Observer. It does not call a model, access a credential, provision a database, claim a Run, or publish anything. The runner copies only byte-verified Eval code into a temporary local directory. Its fake native originals and scores use `sourceType: synthetic-fixture` and never enter the live batch or denominator.

Inputs are the same frozen plan, request, and complete bank used by `prepare-native`, plus the fixture file, authorized upstream ref readback, and a dedicated absolute scratch directory **outside** the candidate and the two Eval checkouts. The candidate checkout must be clean and its HEAD, tree, and package version must match the plan. Although `build` can prepare a planning artifact before the version bump, rehearsal cannot qualify an old package version.

1. Obtain raw, fresh `git ls-remote --exit-code origin refs/heads/release/$VERSION` stdout through the already-authorized GitHub route. Save the one tab-delimited line verbatim. The offline command verifies that the observed ref and commit match the plan; it does not contact GitHub, prove the age or origin of a caller-supplied file, or replace the fresh ref check immediately before Stage admission.
2. Use the [selector commit](https://github.com/hpoenixf/fundlix-eval/tree/5d5c7f2f83ba06f8aa537e71c360c398e110284a) already pinned by the planner, and [Observer commit](https://github.com/hpoenixf/fundlix-eval/tree/5784d8239bef35aae05135d39d3674c36889354c) for this rehearsal. Use separate local checkouts if required. Never silently substitute another installed version.
3. Write `fundlix-release-rehearsal-fixtures@1`: an object with `schema` and `cases`, exactly one synthetic fixture for every selected projected case and none for unused pool entries. Each fixture has `caseId`, `caseVersion`, `rubricVersion`, `promptSha256`, `rubricSha256` copied from its frozen plan row, plus `positive` and `negative` strings. Use a prompt-compliant, complete positive without a trailing Chinese full stop, and a nonempty one-line answer with a wrong value or omitted field for the negative. These inputs are synthetic examples, not captured original answers.
4. End each of the four release-linked prompts with one exact, standalone directive: `Output contract: exactly one physical line, without Markdown or extra text.` or `输出契约：整个答案只能是一条物理行，不换行、不加 Markdown 或解释。` Review the rest of the prompt for conflicting prose; the command rejects explicit multi-line directions, but does not infer every possible natural-language constraint. The v2 limit applies to the **whole answer**, not separately to each rubric criterion. Multi-line context in the prompt is fine.

```sh
# Give all nine arguments as absolute paths. Keep inputs and outputs outside the clean candidate.
(umask 077; set -C; node scripts/release-preflight-rehearse.mjs \
  "$FUNDLIX_CHECKOUT" "$PINNED_EVAL_SELECTION_CHECKOUT" "$PINNED_EVAL_OBSERVER_CHECKOUT" \
  "$REQUEST" "$CASEBOOK" "$PLAN" "$SYNTHETIC_FIXTURES" "$REMOTE_REF_READBACK" \
  "$PRIVATE_SCRATCH_PARENT" > "$REHEARSAL_PROOF")
```

Successful rehearsal gives a deterministic `fundlix-release-rehearsal-proof@1` with source, plan, projected casebook, fixture, and observed-ref hashes; the two Eval pins; and counts, not answers. For all ten, the pinned evaluator and observer must agree in five scenarios: correct, wrong or missing, optional final Chinese `。`, an internal newline, and an extra conflicting value. This certificate is neither live qualification nor publication approval.

Before adding any Stage reservation, require this proof for the actual candidate, the applicable successful CI runs, and freshly observed unchanged remote ref. Rerun the same command with `--expect-proof "$REHEARSAL_PROOF"` appended to check the exact proof bytes against all current inputs. A mismatched plan, fixture, grader, version or ref stops preflight; it is not a reason to rerun a paid question. Candidate CI, synthetic rehearsal, notes, and isolated Stage preparation can run in parallel on the same fixed SHA. Dispatch waits on applicable CI, rehearsal and verified Stage admission; changes to release-note wording do not require a model call.

The repository's provider-free regression can use the same pins:

```sh
FUNDLIX_PREFLIGHT_TEST_EVAL="$PINNED_EVAL_SELECTION_CHECKOUT" \
FUNDLIX_PREFLIGHT_TEST_OBSERVER="$PINNED_EVAL_OBSERVER_CHECKOUT/integrations/observe.mjs" \
node --test test/release-preflight-plan.test.mjs
```

## Review scope and produce notes

Use the latest official stable tag, the packaging candidate and the applicable roadmap (for v1.4.2, review #427, #428 and #429). A later roadmap or compatibility item is not part of the candidate merely because it is linked. Check merged and reverted work against the final diff; record independently unverified paths, migration/upgrade notes and exclusions. Fundlix Data is deferred from v1.4.2, and SQLite cleanup is not a blocking dependency. This review and the independent optional fixed-casebook publish gate remain separate.

Once the candidate package's version actually matches the plan, use:

```sh
node scripts/release-scope-notes.mjs notes "$FUNDLIX_CHECKOUT" "$PLAN" "$SCOPED_EVIDENCE"
```

`SCOPED_EVIDENCE` schema `fundlix-release-notes-request@1` has `version`, `candidateSha`, `planSha256` (exact verified plan bytes), `roadmap` (Issue numbers), `pulls`, `issues`, `entries`, and `unverified` (plain statements). Prepare it from the **authorized GitHub read and real diff**, not PR-title similarity:

- Every pull has `number`, canonical `url`, `merged: true`, actual `mergeCommit` in the first-parent range, and explicit `links` of `{issue, relation: "closes"|"refs"}`. Use an empty links list only after checking; render that as **No linked Issue**. Every Issue mentioned, including roadmap entries, has one separate `{number, url}` record from the same repository. No unrelated or duplicate records.
- Every first-parent commit has one `{commit, pr, category, title, paths}` entry. Leave `pr: null` for a confirmed direct commit, never to hide a merged PR. Use one of Features, Fixes, Compatibility, Deprecations, Verification, or **Not shipped**. Exclude reverted/unfinished changes from the shipped groups. Shipped paths must be changed by the commit and still in the net diff; reviewers must still check retained behavior when multiple commits touch a path.
- This offline cross-check cannot attest who gathered GitHub metadata or whether prose faithfully represents the diff. Tags and GitHub data still need independent readback by the sole publisher. Keep the notes in the released checkout and link the actual tag, not moving `main`. If adding notes changes the candidate, review and re-pin the final revision; do not claim a pre-notes commit is the tagged source.

## Report the three counts without importing previous usage

```sh
node scripts/release-scope-notes.mjs report "$PLAN" "$RESULT_ROWS"
```

`RESULT_ROWS` uses schema `fundlix-release-case-results@1` and the same `version`, `candidateSha`, `planSha256`, with one `rows` record for every frozen case, including not sent and unknown. A row is:

```json
{
  "caseId": "one-frozen-case",
  "runId": null,
  "dispatch": "not-sent",
  "original": null,
  "eval": { "verdict": "unscored", "answerSha256": null, "rubricSha256": null }
}
```

Other dispatch states are `sent` (confirmed) and `unknown` (not counted as sent). Use `original: {runId, answerSha256}` only for an independently read-back same-Run answer. A scored row's Eval verdict (`pass`/`fail`) binds to that answer hash and the frozen rubric hash. Report sent/original answers/Eval passes separately, alongside planned and unknown. No raw answer, token counts, receipt lookup, price, or previous-version budget belongs in the report. The 100 Astra requests are a **new per-version ceiling** and one request per case remains the cap; neither the plan nor this report authorizes spending, retries, or release.

# Publication workflow

## Pre-release scope review

Starting with the next release, review the scope **before approving a publish request**. Compare the latest stable release with the exact proposed source, not with a feature list. Use the current roadmap milestone and its agreed deliverables as the reference:

- Record the base tag and full candidate commit. For each planned delivery, link the actual diff, issue or PR and its verification. Mark work that is deferred, still partial or not yet tested; it cannot support a release claim.
- List compatibility changes separately: runtime or installation requirements, CLI/API behavior, defaults, and data or configuration changes. Distinguish verified compatibility from untested paths, and note any operator action needed.
- Choose and record the version number from the actual scope and compatibility impact. Pin the candidate before sending live questions. Map the four change-specific questions below to the real diff, and verify that the complete frozen question set supports the release claim.

Use the [offline release preflight and scope review](release-preflight-plan.md) to check the frozen ten cases, candidate version, first-parent PR/Issue coverage and the three report counts. It does not approve publication or consume the previous version’s allowance.

If the roadmap scope, code, version number, question set or available evidence do not line up, stop before approving or updating `.github/release.json`. Correct the scope, version or cases, then re-pin the affected candidate and recheck; **do not create the tag** while the discrepancy is unresolved. This review is a release preparation step, not a change to GitHub protections or a substitute for the normal publisher. Its introduction does not reopen the already completed cohort.

### Version notes and linked changes

Starting with the next release, include a versioned change list and link to it from the GitHub Release at its tag, not to a moving `main` page. Use [Apache Kafka's versioned release announcements](https://kafka.apache.org/blog/releases/) as a reference for discoverable, per-version notes. Group the changes as **Features**, **Fixes**, **Compatibility**, **Deprecations**, and **Tests**.

- Inventory the previous official stable tag through the frozen candidate with `git log --first-parent <previous-stable-tag>..<candidate-sha>`. Verify which PRs landed using their merge or squash commit and the final diff. Exclude planned or unmerged work and do not present reverted work as a shipped change. Identify direct commits as such rather than inventing a PR.
- Each entry states the actual change, links its PR and identifies the verified Issue relationship. Distinguish `Closes #N` from `Refs #N`; a reference or partial implementation is not a closure. Where no Issue link can be verified, write **No linked Issue**. Do not infer links from similar titles.
- Reconcile the final notes with the frozen candidate before approving the publish request. Keep prior releases unchanged; this inventory does not apply retroactively to the current release.

## Release acceptance for new Fundlix versions

1. Freeze the release candidate, question set, Run IDs, model and scoring rules before dispatch. Use **GPT-6.3 Astra** (`gpt-6.3-astra`) by default. Each release has its own limit of **100 real test requests**, at most **one per question**. This is a cap, not a target or permission to spend. An in-progress batch keeps its frozen scope; do not pull in earlier versions or run extra questions to replace misses.
2. Use the authorized native Fundlix CLI path. Retain every attempted question and its original outcome. Read the existing Run's original answer, not a new response. A timeout, unknown result or missing original cannot be promoted to a success or replayed just to improve the batch.
3. Report three counts for the same frozen batch: **requests sent**, **original answers read back on the same Run**, and **original answers passed by public Fundlix Eval**. Use the original verdict, not a regrade. An unverified send is not counted as known sent; an unscored or failed answer is not a pass. Record the fixed candidate and rubric alongside the counts.
4. Score only the saved originals with [public Fundlix Eval](https://github.com/hpoenixf/fundlix-eval), without resending questions. For a new frozen batch, [prepare its exact release casebook and private CLI handoff](release-preflight-plan.md#prepare-an-opt-in-native-eval-batch). When both the CLI handoff and the matching Eval observer are available, the observer can apply the offline rules as each original arrives or reconcile saved originals later. This is opt-in local scoring, not an online judge or a changed release gate. Historic batches and their verdicts stay unchanged.
5. **Do not look up, reconstruct or report provider usage or native/transport usage receipts for release acceptance.** Their presence is not a test, scoring or publication requirement. The original answer and its Eval verdict are the acceptance evidence. Keep independent safety, install and repository checks; never label a fixture or an unsupported path as a live pass. The [dated live-validation campaigns](live-validation.md#release-qualification) describe historical evidence and scope, not prerequisites for this workflow.
6. Audit all newly reachable objects. The sole publisher uses authorized non-force writes, preserves remote content and verifies ref/tree/blob/actual bytes plus original CI. Tag/Release points to the actual final package, not merely a local/source hash.
7. A GitHub Release is not authorization to deploy. Follow the [production server rollout](#production-server-rollout-after-a-stable-release) only when separately authorized.
8. Update README, article mappings and deployment claims only to proved scope. Norm/metadata correction is not a product release. Historical tags and measurements remain unchanged.

### Ten questions for each subsequent release

Freeze exactly **ten distinct questions** before running the next and later release cohorts:

- **3 fixed basics**: repeat the same core questions across versions.
- **3 seeded draws from the question bank**: freeze the eligible pool/version, sampling method and seed; save the selected IDs so someone can reproduce the draw. Exclude questions already used in the batch. Do not change the seed or selection after seeing results.
- **4 questions on this release's changes**: link each one to the specific changed behavior (for example a PR, issue or contract) and state what its original answer should demonstrate.

By default, the Eval rubric tolerates at most one optional terminal Chinese full stop (`。`) on a graded line. Do not silently add other tolerances. Keep the original verdicts for already run batches, including the current one; neither this rubric default nor the 3/3/4 split applies retroactively.

## Opt-in GitHub Releases

After the applicable qualification and review above, the sole publisher may use
[the release workflow](../.github/workflows/release.yml) instead of creating a tag manually:

1. In **one same-repository release PR**, bump the stable package version and lockfile,
   update the reviewed module map as usual, and add or replace `.github/release.json`.
   By default its **only** keys are `publish` (boolean `true`), `version` (the new `x.y.z`,
   no `v`) and `notes` (nonempty public Markdown). A fourth key, `evalGate`, is allowed
   only for the [optional Eval receipt gate](#optional-eval-receipt-gate) below.
   Do not include this file in ordinary PRs. Do not change workflows in a release PR.
2. The repository owner merges that PR into `main` with a merge commit or squash.
   A direct push, a previous PR's checks, an unchanged request or a version bump
   alone is not sufficient. Merge through an identity that generates a push event;
   a merge using another workflow's `GITHUB_TOKEN` normally does not.
3. The release run calls Verify, Quickstart, PostgreSQL (including all four HTTP
   contention checks) and owner-memory pgvector on the same push SHA in parallel.
   These read-only runs are intentionally independent of ordinary push/path filters.
   Only the final job has `contents: write`. It never checks out or executes candidate code.
   It checks the merged PR, exact request, version increase, latest release and current
   main before writing. Keep main stable until the run finishes.
4. Verify the published tag and public Release against that SHA. An interrupted run can
   be rerun on the same push: it reads before writing, can finish a matching tag and
   never repairs conflicting tags, drafts or notes. On a permission error, identify
   the blocking rule; do not force a ref or add credentials. A newer main supersedes
   an unfinished publication. For an orphan tag, independently recheck the exact
   Git ref, the original green run, the approved notes, and whether any Release
   already exists. Only the authorized publisher may then finish that same tag
   manually when still appropriate. Never move it to the new main or reuse it.

There is no npm publish or server rollout. No repository workflow listens to tags
or releases; do not depend on bot-generated events for follow-up verification.
See GitHub's [trigger rules](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow)
and [same-commit workflow calls](https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows).
Run `node --test test/release-workflow.test.mjs` offline to exercise the writer against a simulated API.

## Optional tested Linux bundle

On `release/<version>`, prepare one immutable [candidate download](deployment-recovery.md#obtain-a-candidate-archive-without-rebuilding-it-on-a-server).
Qualify Stage against those exact bytes. In the same owner-approved release
intent, add `"deploymentAsset": { "artifactId": <numeric Actions artifact ID>,
"sha256": "<Stage-tested tarball SHA-256>" }`. Keep `candidateSha` as the
tested first parent; the artifact's producing run must be the successful,
manually dispatched Quickstart workflow for that same commit and branch.
Do not use the Actions ZIP digest for the inner tarball field.

The publisher verifies the approved tarball and checksum before creating a
tag or draft. Only `fundlix-linux-x64.tar.gz` and `SHA256SUMS` are uploaded.
It reads both digests back while the release is still a draft, then promotes
that draft to stable. An interrupted run reconciles the existing draft and
same digests before writing, never replaces conflicting assets or retags.
A completed release or its main back-merge verifies the recorded digests
without needing the temporary Actions artifact. After publication, verify
the unauthenticated public download and fresh CLI install separately.

This route needs `actions: read` on the existing publish job to download
the earlier candidate. Nothing here enables that permission automatically.
Without it, or with an expired artifact, the opted-in route fails closed.
Do not switch to a new credential, rebuild the release tag, or drop the
intent to make that check pass. Legacy source-only release intents without
the field continue to use the existing path.

## Optional Eval receipt gate

Leave `evalGate` out for the ordinary process. Publishing makes no additional Eval evidence requests
by default; the publisher still reviews this release's three acceptance counts and the existing safety
checks. Here a _receipt_ is a sanitized document about saved originals and Eval verdicts, **not
provider usage**. The existing optional gate is limited to its pre-registered v2 profile below. Do
not relabel this release's offline results as that evidence, or enter a later 3/3/4 cohort as
that fixed casebook. Those cohorts use the reviewed original answers and public Eval scores;
a gate that accepts their per-version plans would be separate work. An interrupted publication
cannot drop an Eval gate it previously opted into.

To require Eval for a single release, for example `1.4.1`:

1. **Register before running the batch.** In a separate reviewed change to `main`,
   add `.github/eval-release/v1.4.1.plan.json`. Use the tested Fundlix source commit,
   not a branch or the future release merge SHA. The first supported Eval profile is
   the pinned [public v2 casebook](https://github.com/hpoenixf/fundlix-eval/blob/a00a25dde83b78a0e9b8048b40cf3c569eeeb0d6/examples/native/v1.4-cli-cases-v2.json).

   ```json
   {
     "schema": "fundlix-eval-release-plan@1",
     "version": "1.4.1",
     "candidateSha": "<40-character Fundlix commit>",
     "evalCommit": "a00a25dde83b78a0e9b8048b40cf3c569eeeb0d6",
     "casebookSha256": "62edeb52c2a61d44620aa40679956967a6b0f0d78b645fb80a151929f6593fa9"
   }
   ```

2. **Retain and score exact saved originals.** Run the ten registered questions from
   that candidate using the ordinary live acceptance process, then score their original
   CLI reports offline with the pinned Eval v2 profile. Do not discard misses, replay a
   real request to obtain a better answer, use the bundled example reports, or rename a v1
   score. From the reviewed originals, prepare `.github/eval-release/v1.4.1.receipt.json`
   with this shape (illustrative only; the actual receipt needs all ten rows):

   ```json
   {
     "schema": "fundlix-eval-release-receipt@1",
     "source": "owner-attested-live-cli-originals",
     "planSha256": "<64 lowercase hex characters for the exact registered plan file>",
     "results": [
       {
         "caseId": "lantern-envelope",
         "runCommitment": "<64 lowercase hex characters>",
         "originalAnswerCommitment": "<64 lowercase hex characters>",
         "passed": true
       }
     ]
   }
   ```

   Use distinct run commitments, derived consistently from the original Run IDs with the
   same private per-batch key. For example, HMAC-SHA256 over `run:` plus the exact ID
   and separately over `answer:` plus the exact answer bytes. Keep the key, actual Run IDs,
   prompts, answer bytes and raw Eval reports in the operator's private records. No billing
   or user data belongs in the public receipt. A missing original makes this opt-in receipt
   incomplete; a genuine original with a failing v2 score gets `passed: false`.

3. **Add the receipt to the release PR**, and set
   `"evalGate": {"receiptSha256": "<SHA-256 of this exact receipt file>"}` as the fourth
   intent key. Hash the final bytes after formatting (`sha256sum` on Linux or
   `shasum -a 256` on macOS); do not reformat either file after hashing. The approved PR
   and final merge must contain identical receipt bytes. The plan must already exist on
   the preceding `main` commit and remain unchanged.

The publisher requires all ten registered cases, ten distinct run commitments and at
least nine v2 passes. It compares all tracked non-release files from the tested candidate
and the final merge by Git tree paths, types, modes and blob IDs. Only the enumerated
release intent, plan and receipt, bilingual README/module/verification metadata and
package manifest **root version fields** may differ. Dependencies, package scripts and
other tracked files may not drift. Put any other release documentation in the candidate
before testing. A gate failure prevents tag and Release writes. It never starts a model,
Eval runner, or deployment.

This is a consistency check on **owner-attested evidence**, not independent proof of a
live provider call, answer authenticity, model quality or a provider usage record. The hashes bind
reviewed documents, not provider assertions. Registering separately makes the frozen plan
inspectable before release; the publisher cannot infer when a remote model actually ran.
Run `node --test test/release-workflow.test.mjs` to exercise the real publisher logic offline
with simulated GitHub responses.

## Production server rollout after a stable release

This is an operator step for the authorized production deployment, not an automatic GitHub trigger. A draft, prerelease or docs-only update does not trigger production rollout. Keep three outcomes distinct: **GitHub release**, **staging qualification**, and **production rollout**.

- [ ] **Pin the build.** Read back the GitHub Release and confirm its stable tag resolves to the final qualified commit. Prepare a separate installation from that commit and its dependency lock using the supported runtime; verify commit, lock and build before switching. Do not deploy moving `main` or substitute a staging checkout or state.
- [ ] **Check compatibility and rollback.** Follow the [operator upgrade checklist](upgrade-guide.md#operator-release-checklist). Retain the current known-good artifact, service configuration and recoverable backups. Stop new admissions and let old Runs finish on their original Runtime, or isolate that deployment and its data. Rehearse any required state migration and rollback in isolation before cutover. If active or unsettled work, state compatibility, or safe rollback cannot be established, leave production unchanged and record the rollout as blocked.
- [ ] **Switch and verify.** Use the existing authorized operator path. Preserve the production configuration, access controls, credentials and data; do not copy staging state. Verify the active service is running the tagged build, health checks pass, sign-in still works, and a previously saved answer can be reopened from History without replay. Verify scheduled work cannot run twice. Prefer provider-free checks and reuse valid staging evidence; do not rerun the live cohort in production.
- [ ] **Record the outcome.** Mark production complete only after those checks pass. On failure, stop new admissions, restore the previous known-good service when safe, and verify health, sign-in and History again. Preserve original Runs, committed outputs and uncertain effects; never restore a stale snapshot over newly committed work. Record the deployed or restored version and the blocker, without private infrastructure or user data in public evidence. A published tag remains published even if rollout is blocked or rolled back.

## Test completion includes evidence-preserving cleanup

After a test reaches a verified terminal state, follow the [cleanup discipline](live-validation.md#test-completion-and-cleanup-discipline) promptly: preserve original evidence first, retire only owned unused temporary state, and record measured space reclaimed. A test is not operationally finished merely because its assertions passed. Do not change pinned inputs while another cohort is running.

## Six-layer README synchronization

`docs/module-status.json` is the only source for the bilingual module map, accessible SVGs and detail pages. It describes reviewed public scope, not an acceptance score. Existing article coverage and immutable release evidence remain their own authorities.

Before changing `package.json` to a new version, review affected module rows, source links, boundaries and the version's actual evidence. Set `reviewedVersion`, `reviewedSource` and `evidence` to that reviewed scope, then run `npm run docs:sync`. Do not relabel old evidence as a new pass. New module ownership needs an explicit placement; file existence cannot decide maturity.

Normal `npm run build` regenerates both README sections and images from this reviewed source, so release preparation keeps them synchronized. `npm run docs:check` runs before CI build and rejects stale generated bytes or a package/reviewed-version mismatch. Commit generated files with the source, preserve existing remote content, and perform the usual remote readback. A passing declaration check does not prove the review was correct or publish anything.

This is build-time synchronization plus a CI gate, **not a GitHub Release listener or autonomous push service**. A release made outside the normal build/review process does not update main by itself. No write token, new scheduler, permission expansion or paid model call is required.

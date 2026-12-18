# Fundlix release gate: consume Eval with independent native evidence

This patch is a proposed control-plane change, **not an activation**. It creates no trust
file, key, credentials, operator binding, settings or signed results. It must be reviewed
and merged separately from a version or release-intent change. Do not apply it to the
already frozen v1.3.14 candidate.

## What the gate trusts

1. **GitHub's release event:** the existing non-forced push to owner main, repository ID
   `1434437757`, and the pushed commit and first parent read from the GitHub API. The
   candidate's actual Git tree and requested version must match the control-plane config.
2. **The current owner-reviewed trust anchors:** a separate owner-merged, same-repository
   PR must install or rotate `.github/eval-release-trust.json` as its **only changed file**.
   The gate checks that this install merge is on the previous main's ancestry, verifies the
   owner merger and same-repository PR head, and pins byte-identical anchor blobs at the
   approved PR head, install merge, prior main, and release commit. A direct push, mixed PR,
   old/rotated blob, missing anchor or keys copied into the evidence cannot qualify.
3. **The independent signers:** the native verifier attests the actual protected native
   Run, original response and usage, cold read-back and settled accounting under its own
   control before signing. Eval starts, grades, and aggregates ten frozen cases, binding the
   exact signed native payload. Its separate key cannot sign native evidence. Neither
   assesses live success from a fixture, self-reported booleans, or release notes.

## Bootstrap, cutover and rotation

- **Prepare without switching publication.** Review the offline verifier and CI adapter
  together; independently establish the signer identities, allowed profile, actual
  receipt/ledger proof, key-custody policy, and the sanitized evidence delivery. No
  existing owner-approval or CI check may be turned off to get past the first run.
- **Install trust in a separate owner-approved PR.** The owner and independent reviewer
  verify the public-key fingerprints, role separation, which source each signer can read,
  and the frozen plan/ledger binding. The data-only file would have
  `{"schema":"fundlix/eval-release-trust@1","nativePublicKey":"<Ed25519 PEM>","evalPublicKey":"<different Ed25519 PEM>"}`.
  Do not commit samples, private keys, account identifiers, raw logs, actual answers,
  holdings or credentials. After merge save the install commit ID. This patch does not
  include or create that file.
- **Merge this workflow change independently.** The changed workflow is
  `.github/workflows/release.yml`. Keep this PR separate from `.github/release.json`,
  tags or package-version changes. It adds a required read-only job: no activation switch,
  no override, no fallback to old declaration JSON. If merged before trust/transport is
  ready, any later formal release is intentionally blocked. An old workflow invocation
  from before cutover must never be represented as Eval-qualified or used to skip this gate.
- **Rotate or revoke deliberately.** For rotation, repeat the dedicated owner-approved
  data-only PR, independently review the replacement keys, and freeze new evidence
  under the current anchor. Referencing a superseded install does not restore its keys.
  If either key or proof custody is suspect, stop publication and revoke/retire the
  active trust by an independently reviewed change. A missing anchor blocks publication
  until a separate fresh installation. Do not resend an uncertain old case to “fix” a
  receipt. Reconcile old claims/ledger under their original frozen identities.

The only additional per-candidate control input is the **pointer**, repository Actions
variable `FUNDLIX_EVAL_RELEASE_CONFIG`. Its owner/custodian must freeze it independently;
the variable is not a key, credential, or proof of qualification. It contains
`{schema:"fundlix/release-gate-protected-config@1",expected,evidenceBlobSha,trustApprovalCommit}`.
`expected` contains the repository ID, exact candidate commit/tree/version, profile,
Eval run ID, frozen plan SHA-256, native execution identity, and separate safety-receipt
digest. The verifier matches the commit and tree to the official event/API and these
identities to both independently signed payloads. Installing or updating this variable
is **not performed by this patch**.

## Evidence transport and wire

Use an existing approved **same-repository GitHub Git data route**. The proposed public
delivery holds only the ten synthetic case IDs and digests, bounded receipt metadata,
accounting state, public signatures and scope. The custody team must separately approve
every field before publish; otherwise do not put that cohort in a public Git blob. A
release controller pins the content-addressed blob ID (reachable via an approved evidence
reference); receiving a GitHub artifact, comment, arbitrary URL or unreviewed ZIP is not
enough. The gate does GET-only fixed same-repo REST calls with its existing
`GITHUB_TOKEN` granted `contents: read` and `pull-requests: read`; it checks the returned
Git object's size/hash before parsing, and never contacts a provider.

The blob contains only `{nativeEnvelope,evalEnvelope}`. Each envelope has
`{payload,signature}`, unpadded base64url. Payloads use compact UTF-8
`JSON.stringify`; signature input is `Buffer.concat([Buffer.from(schema + '\0'), payloadBytes])`.
Native schema: `fundlix/native-release-evidence@1`; Eval schema:
`fundlix/eval-release-assessment@1`. The aggregate references the **raw signed native
payload's SHA-256**, not a mutable path. The frozen plan is
`{profile,cases:[{id,questionSha256,rubricSha256},...]}`; authenticate its exact
digest and retain all ten original ordered attempts. A native pass requires actual
settled usage, an independently recorded accounting receipt, and matching original/cold
answer bytes with no cold generation. One known terminal failure stays in the denominator.
Unknown provider or accounting state, a missing attempt, duplicate receipt/conversation
Run, or changed read-back fails closed. No code here moves money, refunds, releases a
reservation, or retries a task.

## Release execution and unverified parts

The read-only job checks out **only** `github.event.before` using a pinned action with
`persist-credentials: false`. It rejects gate/anchor changes in the release merge and does
not execute the pushed checkout or supplied artifacts. The privileged publisher executes
its existing inline writer only, and now additionally requires the same workflow's Eval
job success. Exact-SHA Verify, Quickstart, PostgreSQL and Owner Memory are still required;
no owner check, monotonic version/lock verification, tag immutability, reconciliation or
macOS independence has been changed.

An exact merge SHA cannot be known before the owner merges its release metadata. It is
safe for the first gate to stop without signed receipts. Freeze and qualify the exact
pushed commit/tree, pin approved receipt pointers, and retry **the failed job on the same
SHA/ref**, without reissuing a prior task. GitHub documents
[same-event reruns](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs);
check that the actual GitHub run picks up the newly configured pointer before relying on
its result. A moved main remains a publish refusal; no retagging or historical SHA claim.

Offline tests exercise the proposed publisher's dependency and a mock GitHub API through
both signed payloads and trust installation/rotation checks. **Not verified in an actual
GitHub Actions run:** the owner-approved trust installation, repo's control-plane access
policy, same-repo evidence transport after signed production receipts, pointer availability
on same-SHA rerun, signer identity/custody and live cohort. Do not activate until these have
been reviewed and the live authorized integration is separately proven.

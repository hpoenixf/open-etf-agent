# Five independent candidates: coordinator interface verification

All five feature candidates were qualified in their independent worktrees and backed up to their own non-force WIP refs. This directory records the coordinator's single composition check. It does not create a release or change package versions. The final v128 follow-up containing these records changes engineering evidence only.

## Fixed inputs and method

Common main: `7ecf21c8c3c0d6e069cd5cf2350e14f3feeaaa57`.

| Candidate | Frozen WIP source commit |
| --- | --- |
| 1.0.24 recovery | `5a6add523b31e10128aa3134f69b4058f201b160` |
| 1.0.25 financial report | `16e22c147fde50f01fc51132c335b3ad66248346` |
| 1.0.26 portfolio ledger | `3b2f0feb46c3748a49cae4f5a8ef74893398ee55` |
| 1.0.27 scheduled delivery | `7b4f615a5d63541b419f0990fe303cae2370697c` |
| 1.0.28 quality gate | `47db1e76e726ba49caf3df098448d0633b22760b` |

Starting in a detached worktree at that main, apply each complete binary diff against the common base with `git apply --3way`, in order 125, 124, 126, 127, 128. This produced one local single-parent snapshot, without running `git merge` or pushing a combined branch. The only shared changed path was `src/research-project.mjs`; the three-way application preserved both PDF/original-read wiring and ordered delivery wiring. No unresolved conflicts remained. The text whitespace check excluded original PDF format bytes; the PDF bytes were not rewritten.

Expected assembled tree: `349768ed7e25d7c27cc3ce12b207a708bd503afe`.

Local source commit: `1852b074e95ee64429ce85ff7e7e03f6527e6270`. Its original commit object is retained in `composition-commit.txt`, for reconstruction after the exact tree has been materialized. It is intentionally not a remote release/ref.

The original native-ESM build completed with Node 26.11.1. Its shipped build digest is `19b7729651c1b61f07d206820d71ded21555c26c92d75f17a9196a4acb1b2269`. The quality gate checked each shipped blob against the committed source before and after capture.

## Actual shared user paths

| Path | Result | Original receipt |
| --- | --- | --- |
| Cold mixed-source search/PDF and interrupted section recovery; deep search/PDF/chart/sections/final | 2 passed, 0 failed, 0 skipped | `research-interface.tap` |
| Temporary PostgreSQL → confirmed native future occurrence → original Worker → saved report → fake relay | 1 passed, 0 failed, 0 skipped | `schedule-interface.tap` |
| Cold financial import → .20 search → exact PDF page → .21 original-read identity → report → guarded offline verify/recompute/trace | 15 CLI commands exit 0; 26 package members byte-identical, including manifest | `financial-interface.json` |
| Fixed baseline → captured combined build → immutable locks → original .22 replay → .28 layered decision | PASS, 4/4 fixed cases, no missing cases | `quality/report.md`, `quality/decision.json`, `quality/cases/*.json` |

The financial composition uses the original five MIT synthetic PDFs. Its 13 metrics and four ordered charts share the same dataset; the scanned source remains link-only/null and the cross-page table retains both physical pages. Its manifest is identical to the isolated .25 synthetic result. The four official Apple/NVIDIA disclosures were already exercised in the isolated .25 qualification; they were not reacquired or committed here.

The quality baseline was recorded once from the original replay implementation at source `413bcb2480307bd887309beee52ab08088a60bbf`; its build digest is `ce26b31137a917a53be9e65919bf8c0702bfaafeeb53d2d9e859a276252a0f3a`. The combined candidate uses the same frozen policy and four-case cohort. Input, build, command, replay observations, content hashes and lock identities are retained in each case evidence. Full immutable lock directories are execution artifacts; this committed evidence directory is a review record, not a replacement lock package. To make a new runnable qualification, follow `docs/release-quality.md` using the reconstructed candidate and a separately frozen baseline.

## Reproduce the shared checks

Run from the fixed combined checkout with Node 26.11.1 and locked dependencies:

```sh
node scripts/build.mjs
node --test --test-concurrency=1 --test-name-pattern='Deep Project follows|public CLI cold start' test/research-recovery-project.test.mjs

V127_NODE=/absolute/node26 \
V127_PG_BIN=/absolute/postgresql17/bin \
V127_PG_DRIVER=/absolute/node_modules/pg/lib/index.js \
V127_PORT=55428 \
bash scripts/acceptance/v127-postgres.sh \
  --test-name-pattern='confirmed schedule generates through original' \
  test/schedule-delivery-native.test.mjs
```

The exact 15 financial CLI invocations and exit codes are in `financial-interface.json`. Their absolute paths record the actual run; substitute an empty private data directory when reproducing. The last three commands load `scripts/financial-report-offline-guard.mjs`, which blocks network, DNS, subprocesses and parser workers. Quality capture/lock/evaluate command templates and actual lock IDs are in `receipt.json`; use new output directories and preserve the returned IDs externally.

Each standalone lane retains its own acceptance freeze, tests, investigation history and handoff. The coordinator did not repeat those full suites. In particular, .26 reuses its final 18-check receipt because the .14 read-only portfolio dependency is unchanged in this composition.

## Remaining merge checks

| Lane | Required check on the eventual accepted release composition |
| --- | --- |
| .24 | With the accepted .18 Session storage and .23 fallback, kill and start a new Worker around a committed section and an unknown model attempt. Old content, usage and unknown tickets must survive without resending. |
| .25 | Revalidate material/original-page/chart identities and guarded offline recomputation on the final .20/.21 interfaces. This current five-way composition passed that boundary. Native controlled public-PDF acquisition still needs a network-capable environment. |
| .26 | Bind the real authenticated owner/workspace and persistent store; read a historical version and reject a visitor before I/O. |
| .27 | Ensure one scheduler wake owner per workspace, then confirm a future native occurrence through report/fake relay and cold readback, including visitor rejection on accepted .15/.16/.18 dependencies. |
| .28 | Lock the actual committed release build and a representative frozen baseline; preserve all cases and evidence when making the release decision. |

The full .18 and .23 WIPs were not overlaid here. This run makes no claim about real accounts, live provider behavior, OCR, hosted/private GUI authentication, production PostgreSQL roles, real email receipt, or broad financial semantic quality. No production scheduler was touched. No main push, merge, tag, Release or deployment was performed.

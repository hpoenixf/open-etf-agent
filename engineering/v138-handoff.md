# v1.0.38 semantic evaluator handoff

Date: 2026-12-03, Asia/Shanghai. Branch:
`wip/main-agent-v138-semantic-evaluation`.
Common base: `7f2c9676e4505493617a1d62719f165d14b841f3`.

## Implementation and verification

- Complete approved-freeze → optional subprocess → normalized per-case result
  → immutable result/readback path, reachable through the existing eval CLI.
- Real `deepeval==4.3.7`, installed outside the Node runtime; Python 3.12.16 and
  Node 26.11.1 used for acceptance. Package and lockfile are unchanged.
- Six direct semantic adapter checks, including one native four-case end-to-end
  scenario and one controlled HTTP judge path. The existing eval CLI's three
  direct regression checks are separate. Exact reproduction is in
  `docs/semantic-evaluation.md`.
- Native replay/sample bytes remain identical after evaluator absence/crash.
  Missing cases stay in the denominator; source text is not exported in result
  receipts. A fresh native Agent case succeeds after these failures.
- Scripted DeepEval verdicts and controlled local HTTP are synthetic
  acceptance. No live external judge or real semantic quality is claimed.

An intermediate negative run identified a test that supplied an incomplete
judge configuration while expecting an approval error. The test now supplies a
valid configuration and verifies the approval boundary. No approval guard was
relaxed. The earlier failure was not counted as a passing check.

## Independent candidate boundaries

The candidate imports no other new candidate. Other lines can be reviewed or
merged later in any order. The only shared CLI edit is additive command
routing; ordinary replay keeps its original implementation and output.
No hosted UI, production environment, main branch, tag, release, deployment,
real holding, credential, raw provider log or private GUI is included.

README/versions still describe the stable 1.0.23 release. No stable release was
performed, so article/site publication is not applicable to this WIP handoff.
Temporary tests create and remove only their own generated synthetic trees;
the shared dependency/toolchain and the isolated evaluator environment are
retained for reproducibility and the other active candidates.

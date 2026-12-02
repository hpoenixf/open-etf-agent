# Release quality decision

**PASS** — 4/4 passed, 0 blocked, 0 require content review.

Decision: `quality-decision:b830e86ab8c56b48bd09177cd422ce7df2aa5899e8b96ef915b8646a570aeb7a`

Baseline: `quality-lock:c1826b99f42fb02096bdd1908927daf73fa8a92c45b2d86f2bfec9df024a169c`
Candidate: `quality-lock:35d9c6f14d5b06a91cef556ef6a8bc2a50be23699b6306da05f7e1558b547f5d`
Baseline build: `ce26b31137a917a53be9e65919bf8c0702bfaafeeb53d2d9e859a276252a0f3a`
Candidate build: `19b7729651c1b61f07d206820d71ded21555c26c92d75f17a9196a4acb1b2269`

| Case | Decision | Classification | Evidence |
| --- | --- | --- | --- |
| T1 | pass | passed | [case evidence](cases/T1.json) |
| T2 | pass | passed | [case evidence](cases/T2.json) |
| T3 | pass | passed | [case evidence](cases/T3.json) |
| T4 | pass | passed | [case evidence](cases/T4.json) |

The fixed denominator includes failed and missing cases. Expected degradations use the same predeclared policy on both sides. Runtime faults cannot be waived as expected degradation.

Content quality remains unreviewed. This report neither merges code nor tags, releases or deploys a build. Input, artifact, source/build digests and the recorded test commands are linked in each case evidence.

## Exact captured commands

```json
{"baseline":["node","${BUILD}/src/cli.mjs","--case","document-compare","--output","${CAPTURE}/artifacts"],"candidate":["node","${BUILD}/src/cli.mjs","--case","document-compare","--output","${CAPTURE}/artifacts"]}
```

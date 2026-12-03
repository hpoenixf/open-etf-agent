# Release quality decision

**PASS** — 4/4 passed, 0 blocked, 0 require content review.

Decision: `quality-decision:5788dbb2b986d803c4b3162246d1bf24165ac1d3ac8e00c0cae9060ffd6ac055`

Baseline: `quality-lock:88117abe8997563b4c1300a110b62a8dedf4d06aed50bc9ba9fe0ea4c9bac6d3`
Candidate: `quality-lock:bf55b89fda48017e6631b2fb40ce8cc6b80b28429be2f87df6f18fc58ef0160b`
Baseline build: `c455c8150604524758b8dfe3188031f94b3f466dc3d0098b72a1215493f58bc9`
Candidate build: `bdfe0dc261f856b0015ccb1ba0c3a61dbc683fc374239f64a80e16135485476f`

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

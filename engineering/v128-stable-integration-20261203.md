# v1.0.28 stable v1.0.18 integration amendment — 2026-12-03

Writer and publisher: coordinator. WIP: `wip/main-agent-v128-release-quality`.
Previous remote: `bb6649f7f788eabe4220e4e893e89d211b20b4ef`.
New fixed stable source: `4f4b479279faed343520117fd4adef85d4c8119d`.

This prospective amendment retains the original acceptance and 12-case historical result. It does not replace failed observations or claim a new release.

## New risk and frozen acceptance

Stable v1.0.18 packages `scripts/deploy/postgres-runtime.sql`. The previous quality build layout recognizes only the earlier two support scripts, so a real new build is rejected. The .24 continuation also packages its explicitly owned research-delivery migration. Both are shipped support artifacts and must be pinned to the committed source, not excluded from the build digest.

1. Reproduce the old validator rejecting the new stable build and retain the outcome.
2. Accept exact, reviewed PostgreSQL runtime and optional research-delivery migration paths when present in the committed source. Historical builds without these paths remain valid.
3. Missing, modified or unreviewed extra migration assets must fail source/build binding before capture. An edited locked migration must block evaluation with all four cases retained.
4. Exercise one actual capture → lock → cold evaluate lifecycle on the new fixed build, retaining input/build/command identities and the full denominator. Reuse the earlier 12-case evidence for unchanged replay/classification behavior; do not rerun unrelated candidate foundations.
5. At coordinator completion, capture the composed candidates once and compare with a separately fixed baseline. This is a four-case provider-free artifact/runtime judgment, with financial semantics unreviewed.

## File ownership

- `src/release-quality/lock.mjs`: the reviewed native-build asset contract.
- `test/release-quality-lifecycle.test.mjs`: two added build/migration counterexamples, sharing the existing single real capture with the selected cold-lifecycle case.
- This amendment, its JSON receipt, and a small `docs/release-quality.md` update.
- Stable .16–.18 source changes are reused verbatim from the pinned main, via a normal single-parent WIP continuation; no reimplementation or remote merge.

The .24 writer owns the new migration and `scripts/build.mjs` support change. The coordinator does not edit that owner in parallel. No main push, tag, Release, deployment, live model or production database is authorized.

## Result

The original validator rejected the real stable build with `QUALITY_INVALID_BUILD_LAYOUT`; that failed compatibility observation is retained in the JSON receipt. The corrected candidate passed the selected real CLI/cold-evaluation lifecycle and both new migration counterexamples: 3 passed, 0 failed, 0 skipped. Missing and changed migration assets, an unreviewed SQL file, and modification after lock all refuse qualification; locked migration corruption blocks all four cases without losing the denominator.

Independent static review confirmed that a whitelisted-but-untracked optional SQL file also fails exact path-set equality and historical builds without migration files remain valid. The final coordinator capture separately exercises the old baseline and the actual .24 migration. The earlier 12-case classification result is retained and explicitly not reported as a new full-suite run.

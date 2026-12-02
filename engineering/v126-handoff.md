# v1.0.26 candidate handoff

Branch: `wip/main-agent-v126-portfolio-ledger`. Common base: `7ecf21c8c3c0d6e069cd5cf2350e14f3feeaaa57`.

Entry: `node src/portfolio-ledger/cli.mjs help` (or `dist/src/portfolio-ledger/cli.mjs` after the original build). Guide: `docs/portfolio-ledger.md`. Read-only tool factory: `src/portfolio-ledger/query.mjs`; trusted owner/workspace factory: `src/portfolio-ledger/store.mjs`.

Complete path: private preflight → full anomaly review → explicit digest-bound confirmation → immutable version → dated read/compare → original v1.0.14 allocation/look-through → Chinese factual query with version/row evidence. Statement cents reconcile; shares, NAV and dates stay separate. Missing coverage or NAV remains unknown. Eight cold CLI processes cannot create duplicate versions. Old-date imports and same-date corrections preserve all prior versions. Guest/incorrect owner/workspace are denied before I/O.

Verification: Node 26.11.1, `node --test test/portfolio-ledger-*.test.mjs`, final 18/18 pass, zero skip. `engineering/v126-receipt.safe.json` locks source/test hashes and output digest. The initial 16-check result, later cold-initialization failure and review fixes are retained in `engineering/v126-acceptance.md`.

Unverified: real accounts or original statements, hosted authentication/private GUI, PostgreSQL portfolio migration, live model routing. Public data is entirely synthetic. The CLI uses local OS ownership, not a network login.

Required merge check: bind the same read tool to the selected real authenticated owner/workspace and persistent store, then query an old version and deny a visitor before file access.

Only this WIP is authorized for non-force backup. No main, merge, tag, Release or deployment.

2026-12-03 continuation: stable main `4f4b479279faed343520117fd4adef85d4c8119d` is integrated without changing portfolio behavior. Fourteen actual packaged CLI commands passed; all original portfolio/dependency blob identities match the earlier 18-case qualification. See `v126-stable-integration-20261203.md` and its JSON receipt. Hosted identity and real-account integration remain unverified.

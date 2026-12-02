# v1.0.26 stable v1.0.18 integration amendment — 2026-12-03

Writer and publisher: coordinator. WIP: `wip/main-agent-v126-portfolio-ledger`.
Previous remote: `3b2f0feb46c3748a49cae4f5a8ef74893398ee55`.
New fixed stable source: `4f4b479279faed343520117fd4adef85d4c8119d`.

The latest stable .16–.18 changes are applied from their published source without changing the original portfolio implementation. Its owned modules, synthetic fixtures, tests and original .14 projection/private-file dependencies will be compared by exact blob identity before reusing the previous 18/18 receipt. No claim is made that this prior result is a new 18-case run.

The only additional smoke boundary is the actual packaged CLI on the new combined package: preflight → review → confirmation → dated read/query in cold processes. This resolves packaging/entry reachability after the stable source update, without repeating the full concurrent/model foundation. File ownership is limited to this amendment and its receipt; a code fix requires a reproduced failure first.

Real accounts, hosted identity, private GUI and a portfolio database migration remain outside this isolated synthetic continuation. The trusted host must still bind the same owner/workspace and persistent store, deny a visitor before file access, and read an old version during eventual production integration. No actual holdings, accounts or private original files enter the public WIP.

Original acceptance and failures remain in the existing v126 records. No main push, merge, tag, Release or deployment.

## Result

Build passed. Fourteen packaged CLI subprocess commands completed with exit 0: two dates imported in reverse chronological order, explicit review and confirmation, exact-version and dated reads, a repeat cold version read, latest overview, Chinese historical query, history, comparison and look-through. The historical query returns 220000 synthetic cents; the latest date remains February after the older January import. All owned modules, fixtures, tests and .14 projection/private-file dependencies match the previous qualified source byte-for-byte, so the historical 18-case result is reused rather than rerun.

The first smoke assertion compared selector metadata as well as snapshot data: `requestedAsOf` is intentionally null for an exact-version read and the supplied date for a dated read. The corrected probe checks that distinction, compares all snapshot data, and verifies repeated exact-version output equality. No product fix was needed; the first synthetic state is retained. Exact commands, source hashes and limits are in `v126-stable-integration-20261203.json`.

# A — Cross-run research continuity (WIP)

This is an explicitly selected, project-local, user-confirmed continuity ledger. It is not Chat Memory and does not ingest a transcript. A research completion may call `propose` with bounded structured candidates supported by immutable original evidence references; proposals never become confirmed facts automatically.

Run without a model or private data:

```sh
node src/research-continuity-cli.mjs register --project /tmp/followup-demo --id issuer-project --title 'Issuer evidence'
node src/research-continuity-cli.mjs propose --project /tmp/followup-demo --file /path/to/synthetic-change.json
node src/research-continuity-cli.mjs confirm --project /tmp/followup-demo --id CANDIDATE_ID
node src/research-continuity-cli.mjs brief --project /tmp/followup-demo --kind morning --date 2026-12-04
node src/research-continuity-cli.mjs brief --project /tmp/followup-demo --kind evening --date 2026-12-04
```

A change must supply `{kind,topic,subject,statement,period?,evidence:{sourceRef,sha256,locator},review:{due,condition},importance,supersedes?}`. Evidence identity, not wording, is the deduplication key. A corrected record is a new proposal linked to the old confirmed record; confirmation atomically replaces the old active record while retaining both. Revocation and source invalidation remove stale records from daily briefs. Morning briefs contain only active due reviews; evening briefs contain bounded recent confirmed/replaced/revoked/source-invalid transitions. Separate CLI processes read the same durable state. Each invocation is rooted to one explicitly selected Project directory; consumers must bind that directory to their authenticated owner/workspace and must not expose it through arbitrary user-controlled paths.

**Safety and limits.** No model dispatch, no generic scheduler, no trading, no transcript ingestion, no sibling-project enumeration. Mutating calls fail closed while the filesystem lock is held; a lock surviving a process crash requires operator intervention, never silent lock stealing. All facts require explicit confirmation. `readOnly` can inspect only. CI fixture uses synthetic source hashes; no real holdings.

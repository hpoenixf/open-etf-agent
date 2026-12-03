# v1.0.24 candidate handoff

Branch: `wip/main-agent-v124-research-recovery`.

Base: `7ecf21c8c3c0d6e069cd5cf2350e14f3feeaaa57` (published package 1.0.15). Candidate numbering follows the coordinator's current plan; package metadata is not relabelled as a release.

## Delivered

- Opt-in `ordered-research-delivery@1` in the original Project assembly. Original Session fence and transaction persist ordered immutable text, consumed PDF/web citations, and generated chart views before notification.
- Original Runtime, Admission and final Publication remain the execution, debit and completion authorities. Recovery is an observation plus delegation to the existing Worker.
- Unknown external outcomes are read-only. A committed delivery receipt can reconcile after a crash without reinserting content or repeating a debit. Cancellation, failure and repeated recovery retain prior parts.
- Public CLI: `node src/research-recovery-cli.mjs`; packaged CLI: `node dist/src/research-recovery-cli.mjs`. Commands cover submit, first work via resume, status, output, cancellation and the offline synthetic demo.
- Working cold-start demo uses the existing knowledge and PDF import/read protocols; Deep integration additionally executes existing search, real PDF pages, native Financial Chart Skill, sections and final Publication through injected synthetic transports.
- Three thin shared changes: optional Session delivery fact API/schema, Project config/assembly/readback with the mixed text/PDF knowledge-index fix, and the existing research-control delivery category. Runtime and Admission source files are unchanged.

## Reproduce

Use Node >=26.8.1 and <27. Qualification used Node 26.11.1.

```sh
node --test --test-concurrency=1 test/research-recovery-process.test.mjs test/research-recovery-project.test.mjs
node scripts/build.mjs
node dist/src/research-recovery-cli.mjs demo init --project /tmp/etf-v124-demo
node dist/src/research-recovery-cli.mjs demo work --project /tmp/etf-v124-demo --stop-after-part 1
node dist/src/research-recovery-cli.mjs demo resume --project /tmp/etf-v124-demo
node dist/src/research-recovery-cli.mjs output --project /tmp/etf-v124-demo --run synthetic-long-research
```

Combined qualification: **15 passed / 0 failed / 0 skipped**. The subprocess suite includes real `SIGKILL` and fresh PID recovery, plus rejection of Source-shaped ordinary plugin output without original Host registration; the source CLI suite checks mixed-source cold start, explicit cancellation and no duplicate ticket; the Deep integration checks original-page-backed chart snapshots and original evidence-only debit. Build and a packaged CLI full demo both exit 0. The demo completes with 7 model/6 tool debits; the Deep test completes with 8 model/4 evidence-tool debits; the unprofiled process path completes with 8 model/7 tool debits.

Initial complete checkpoint was backed up without force at remote `77a182fa9f0bf332a8902d66f6138bf8f83d666c` (tree `f8df97ce73e4ffc1bf187d273738ef3f7d53db67`), qualifying 14/14. The subsequent source-admission correction adds the fifteenth case and binds local citations to the original Host result registry; latest WIP SHA is supplied by the coordinator after its normal ref update.

Receipts: `v124-qualification.tap`, `v124-verification.json`, `v124-investigation.md`. Verification distinguishes earlier fixture failures from the single final complete passing run.

## Unverified / limits

- No live provider, real issuer research, semantic investment judgment or production deployment was exercised.
- No combined PostgreSQL adapter verification with v1.0.18 and no combined safe-model fallback qualification with v1.0.23. This candidate's original SQLite path is qualified.
- Private GUI integration remains the documented consumer contract; no browser or private product validation is claimed.
- Dynamic protected knowledge, child and scheduled lifecycle combinations are explicitly unsupported for this profile. Original task deadline and budgets remain fixed.
- Interrupted arbitrary model fragments cannot be restored as delivered content. Only complete, committed sections are delivery.

## Required merge verification

On the combined v1.0.18 storage and v1.0.23 fallback implementation, perform one real stop/new-process exercise covering a committed first section and an unknown dispatched model request. Reopen the same Session/Admission identity and verify identical old text/citation/chart bytes, contiguous ordinals, unchanged settled debits, retained unknown tickets and zero implicit external resends. Review the `send_answer_part` delivery classification and the Project mixed text/PDF scope at that interface boundary.

Only this WIP may be backed up with a normal non-force ref update. No main, merge, tag, Release or deployment is authorized by this handoff.

## 2026-12-03 integration follow-up

The candidate now incorporates the published main dependency `4f4b479279faed343520117fd4adef85d4c8119d` (1.0.18). The dated `v124-integration-20261203.md` amendment records the rows-protocol and Project binding fixes, additive PostgreSQL delivery capability, explicit migration and targeted evidence. Its qualified paths supersede only the earlier PostgreSQL-unverified item; the historical SQLite receipt and other limitations remain intact. Runtime/Admission remain the execution and accounting owners.

Final source checkpoint: `c164a5ebb5ac12f93dd20c77a8918da8ca19a442`, tree `0d4260ea3b61b97fe4ca1e086dc40118a44119c9`. Optional table installation for one role no longer makes an ordinary role without addon privileges globally unusable. The current isolated PostgreSQL receipt has **4 passed / 0 failed / 0 skipped**, including actual worker termination and cold recovery; `v124-optional-role-20261203.json` binds those checks to the source.

The separately composed .23 boundary gate also has **2 passed / 0 failed / 0 skipped** on that final source. `v124-fallback-20261203.md` and its JSON/TAP/patch attachments preserve the exact composition and both Admission conflict decisions. This supersedes the earlier local-fallback-unverified item only. The independent .124 WIP does not contain .23 product source; its explicit integration gate skips cleanly when the dependency is absent. No live provider or production claim is added. The coordinator still owns the single cross-check of the exact combined candidate build described under Required merge verification above.

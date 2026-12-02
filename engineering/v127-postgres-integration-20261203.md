# v1.0.27: integrated PostgreSQL continuation, 2026-12-03

This is a prospective amendment to the completed v1.0.27 candidate. Its original acceptance and receipts remain unchanged. The user requested continuation; permission remains limited to the existing WIP, with no main update, merge, tag, Release, deployment, production scheduler or real email.

## Fixed inputs and file ownership

- Candidate parent: `7b4f615a5d63541b419f0990fe303cae2370697c`.
- Newly accepted stable dependency: main `4f4b479279faed343520117fd4adef85d4c8119d`, released v1.0.18. Its v1.0.16 confirmation module is byte-identical to the candidate copy; v1.0.15 native scheduling entry points are unchanged.
- Stable dependency delta is applied to this WIP without creating a merge commit. The .18 Project selects the original PostgreSQL Session/Admission owners; this candidate continues through the same public Project/native scheduling APIs.
- New owned files: `test/schedule-delivery-project-postgres.test.mjs`, `test/fixtures/schedule-delivery-project-postgres.mjs`, `scripts/acceptance/v127-project-postgres.sh`, and this dated engineering record/receipt.
- No shared Session, Project, Admission or PostgreSQL runtime migration edits belong to this continuation. No business-code change is presumed necessary.

## Frozen incremental acceptance

One new user lifecycle uses a disposable PostgreSQL 17 cluster, separate restricted runtime roles, the original .18 migration and a separately initialized .27 queue schema. It must:

1. Create an explicitly PostgreSQL-bound Project and confirm a future .27 task through the original .16 action confirmation and .15 native occurrence port.
2. Run the original Research Worker with synthetic provider responses, retain its actual publication, then kill the process after native report persistence but before queue settlement.
3. Restart the isolated database and open a new process. Recover the exact original report without another generation, settle one fake relay attempt, and keep relay acceptance distinct from delivery.
4. Read the same task/report and original Session/Admission accounting in another process. Repeated tick/confirmation must preserve bytes, revision and occurrence identity without another provider/mail call.
5. Refuse guest and mismatched workspace HTTP requests through the actual adapter before storage access. Confirm the hosted Project created no SQLite owner files and both database runtime roles lack schema/role creation rights.

The existing 27-case .27 suite and .18 database suite are not repeated. This check targets the dependency boundary that the original handoff left open. All data, questions, destinations and provider responses are synthetic. The script accepts binary locations, never an external production DSN.

## Result

The first fixed incremental run passed: **1 test, 1 pass, 0 failures, 0 skips**, 12.415 seconds, Node 26.11.1, PostgreSQL 17.12 and node-postgres 8.23.1. No business-code correction was required. The original 27-case standalone scope was not rerun.

The original Worker committed a 624-byte verified report, then the acceptance killed the CLI with `SIGKILL` before queue settlement. After a real PostgreSQL restart, a new CLI adopted that original proof, settled the queue and made one fake relay call. A further cold read and repeated confirmation/tick retained the exact report, revision, task occurrence, three Admission tickets and usage `{model:3,tool:2}`. The synthetic provider was invoked only three times across the whole lifecycle. The final mail state was `relay_accepted`, `delivered:false`.

Both restricted database roles were denied `CREATE SCHEMA`; they had no superuser, role/database creation, replication or bypass-RLS privileges. The Project used `postgres@1` and created zero SQLite files. The actual HTTP adapter rejected a visitor before service/storage resolution and rejected a different workspace without invoking reads. This is a synthetic host-session contract test, not a claim about private hosted login.

The environment provides PostgreSQL binaries without psql. The qualification executed the original `scripts/deploy/postgres-runtime.sql` through the already locked `pg` dependency, replacing only its single psql error directive and fixed runtime-role variable. The original migration SHA-256 was `efe11fa471e9848ab6c03b4b63752da0fad206ac50984f65c4d69007bfe3e0ec`; no new production migration owner was introduced. Queue schema initialization ran once as the separate bootstrap role; all runtime commands used restricted connections.

```sh
V127_NODE=/absolute/node26 \
V127_PG_BIN=/absolute/postgresql17/bin \
V127_PORT=55427 V127_KEEP_DATA=1 \
bash scripts/acceptance/v127-project-postgres.sh
```

Machine-readable result, exact source hashes and original terminal output are in `v127-postgres-integration-20261203.json` and `v127-postgres-integration-20261203.tap`. The qualification owns its disposable cluster and stops it on exit. `V127_KEEP_DATA=1` preserves the private synthetic state; failures retain it automatically. No external DSN is accepted by the runner. Documentation and the existing handoff receive only pointers to this dated result.

## Remaining boundary

The latest accepted .15/.16/.18 public interfaces now passed this specific native PostgreSQL lifecycle. The private host still needs one actual wake owner per workspace, real session/role mapping and the same cold read/guest refusal at its mounted API. Live provider behavior, real recipients, supplier webhook authentication, production schema permissions and active Watch/digest migration remain outside this run. No production service or scheduler was touched.

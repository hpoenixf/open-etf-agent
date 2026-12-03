# v1.0.35 owner-memory candidate handoff

## Baseline and scope

- Common base: `7f2c9676e4505493617a1d62719f165d14b841f3` (main v1.0.23).
- Own branch: `wip/main-agent-v135-owner-memory`.
- Continued old WIP: `81f520a9be85b74ce64de75f6f8b57cbd072a72e`, with its three owner-memory modules, HTTP contract and original tests retained.
- The v1.0.34 alias already exists, so this independent candidate uses v1.0.35.
- Implementation boundary: PostgreSQL owner memory, source/revisions, CLI/API, trusted Runtime input and strict Session binding. No second history store, GUI source, real user data, credentials or raw logs.

## Observed verification (2026-12-03)

The focused acceptance script ran on Node 26.11.1 against an independently created
PostgreSQL 18.6 cluster with pgvector 0.8.6. Vectors and model responses were
synthetic; the SQL, extension, HTTP server, CLI processes, Session persistence and
Runtime publication were real.

Result: **12 tests passed, 0 failed, 0 skipped**, consisting of 11 direct core
tests and one complete PostgreSQL/HTTP/CLI/Session process lifecycle.

Verified behaviors:

- Additive migration keeps an existing version-7 record and honestly reports its source/creation metadata as unknown; repeat migration preserves new records.
- CLI create and new Session-backed Runtime process recall use the saved value.
- HTTP source/history read back provenance and versions; edit produces version 2; stale edit returns 409.
- A different Runtime PID sees the new value without the old value.
- Guest and foreign-owner access do not receive the record; temporary and public-data-only contexts perform no memory-store I/O.
- Delete removes current text/vector and all old revision bodies/source metadata.
- After closing the server/host, a new process receives no deleted memory.
- A Run submitted before deletion resumes in a different process with the identical frozen selection, spends one model reservation and durably publishes without the deleted text.
- A delayed embedding result cannot overwrite a committed deletion.
- Store failure and optional input-capacity limits preserve independently available answer delivery.
- Forged in-process contexts, malformed saved bindings and Responses-profile compaction/file-memory mixtures are refused.

Reproduction: `OWNER_MEMORY_PG_BIN=/absolute/pg/bin node scripts/acceptance/v135-owner-memory.mjs`.
Core tests: `node --test test/owner-memory-contract.test.mjs test/owner-memory-runtime.test.mjs`.
All expected assertions are synthetic; test output is not used as a financial or model-quality claim.

## Uncovered / unavailable

An authorized, separate Open hosted-GUI source repository was not available in
the accessible repository inventory. The unrelated Private main GUI is not used
as a substitute. No sidebar source, browser CRUD acceptance, hosted application
mount, production migration or deployment is claimed. The contract contains the
Host wiring and uses existing `submitRun`/`run`; a hosting owner still needs to
connect its authenticated gateway and personal-data-approved route.

Actual pinned embedding-model quality, paid/live provider behavior, and list or
revision pagination beyond the original 200-record bounds were not qualified.
No production data, database, model provider, main branch, tag or deployment was
changed.

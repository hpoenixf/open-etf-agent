# Research tool catalog TypeScript boundary

The [tool menu](../../src/tools/research-tool-menu.mts) and
[research intent and evidence readback](../../src/tools/research-intent.mts)
now run as strict TypeScript. They still receive the existing admitted Host
definitions and recorded call/result history. Catalog projection can hide or
retain an eligible definition, not create or authorize a tool. Reopening
an intent receipt recomputes the same matched evidence without redoing work.

Legacy imports, persisted profile/menu and receipt shapes, exact ordering, offline
restrictions, and original-source identity checks stay the same. No provider,
database, scheduler, GUI or shared Tool Host wiring changes in this slice.

On the native PostgreSQL path, the retained Host awaits the same persisted
Run and Snapshot before authoring or verifying an intent receipt. Synchronous
readers remain valid. A mid-run intent still needs paired original evidence,
and the hosted mid-run adapter still declines reconciliation without proof.
The readback fixture runs against SQLite and, when an isolated
`OPEN_ETF_TEST_POSTGRES_URL` is supplied, PostgreSQL. It checks the original
intent receipts, four model requests and one charged source call after reopening
the same conversation and resubmitting its exact request.

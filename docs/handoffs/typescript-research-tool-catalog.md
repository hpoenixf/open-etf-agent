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

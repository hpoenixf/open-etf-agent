## ADDED Requirements

### Requirement: Portable published report readback

The export command SHALL select a project and Run through existing read-only Publication and Artifact readers. The bundle SHALL contain the complete saved report body and a separate index of recorded public citations, with original numbering and typed locations where available. It SHALL omit private source records and Runtime-generated metadata. An unpublished or unreadable report SHALL produce no bundle.

#### Scenario: Read and check a copied bundle offline

- GIVEN a published report with public and local citations
- WHEN the operator exports the selected Run and copies the bundle
- THEN the body is readable without the original project or a network
- AND the citation index retains public reference numbers and distinguishes extraction chunks from physical page or section
- AND absent public location data stays unknown
- AND a changed member fails offline verification

### Requirement: Read-only recovery of an explicitly reviewed complete result (#199)

The exact recovery export is separate from the summary bundle. It SHALL select one completed, published root Run through existing read-only owners, bind the separately reviewed body digest and its original revision, and transport only that canonical result and verified eligible evidence and registered attachments. It SHALL refuse protected or unsupported evidence rather than transferring raw logs, accounts, credentials, private holdings, live work, delivery state, or a whole Project. It SHALL require a separately verified transfer digest and the original revision ID to return result bytes or a selected artifact.

#### Scenario: Recover a complete approved report in a fresh workspace

- GIVEN a completed report with already verified public (or pinned synthetic) originals and an eligible PDF, CSV, or SVG in its exact revision
- WHEN the local operator approves that result and a fresh workspace opens the same transfer digest and revision
- THEN the original report body, revision, evidence references and selected artifact bytes match the original
- AND a different digest, invalid selected identity, unavailable private source or invalid member never returns replacement contents

#### Scenario: Reopen a completed Daily Brief from its exact saved publication

- GIVEN the Conversation owner completed the original Brief, with cited evidence available through saved public Web readback
- WHEN its exact canonical body and revision are carried to a fresh workspace that has other settings
- THEN the repeated recovery reads the same bytes and evidence without rerunning a model or tool, writing any task, or sending a message
- AND the email presentation, schedules, delivery state, accounts and unrelated history are not exported

### Requirement: One verified original and one Project-owned follow-up

The local Project operator SHALL identify the existing PostgreSQL Project and explicitly approve any mutation. The original Run must be a completed published root report; the verified Artifact revision must contain the specified exact evidence identity. A caller's assertions do not replace the existing Publication and Artifact read-back. No report body or source excerpt is written into the new ledger.

#### Scenario: Separate owner scopes and retained evidence

- GIVEN two existing authenticated local Projects on the same restricted PostgreSQL runtime
- WHEN one owner confirms a follow-up tied to a verified source
- THEN a fresh process for the other Project can neither read nor mutate that item
- AND merely supplying its ID, report selector or the other Project's UUID is insufficient

### Requirement: Durable revision and operation identity

The follow-up owner SHALL append revisions in native PostgreSQL, require the current revision on update/close/revoke, and make identical operation IDs and exact inputs idempotent without changing committed facts. A reuse with different inputs or a competing stale revision SHALL fail. Revocation is terminal; an ordinary listing excludes that item and an explicit lookup or accepted-operation replay reveals only a tombstone. Reconfirming the same original is not a shortcut around revocation.

#### Scenario: Older closed items fill the first list page

- GIVEN more than 32 non-revoked follow-ups in the same Project
- WHEN the local operator requests the ordinary list
- THEN the current items are ordered by due time and ID and a bounded page includes a continuation cursor when more items exist
- AND following the cursor keeps the same Project read authorization and can reach newer open items

### Requirement: Two explicit Daily Brief opt-ins

Only a locally operated, opted-in Daily worker SHALL read the bounded due projection for a freshly admitted labeled brief, and only from open items individually approved for Daily use. At most eight IDs, revisions and UTC due instants at or before the scheduled occurrence cross this boundary. There is no access to titles, prior report or conversation text, recipients, original report pointers or model/tool credentials. The existing conversation owner freezes the metadata for that distinct Run. A missing optional ledger omits the projection without replaying the watch or falling back to history. New reads do not surface a revoked/closed item; already accepted original Runs are not rewritten.

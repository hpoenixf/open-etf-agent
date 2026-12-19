## ADDED Requirements

### Requirement: Standalone consumption
The repository SHALL expose a separately packable Bridge and query JSON Schema with no dependency on Fundlix or the official SDK.

#### Scenario: Empty application
- **WHEN** a consumer installs only the tarball offline
- **THEN** it imports the public API and contract and queries a local sample without host modules

### Requirement: Scoped discovery
The Bridge SHALL list, search and describe versioned capabilities from explicit providers and dispatch only by a current opaque handle.

#### Scenario: Novel metric and stale handle
- **WHEN** a host refreshes with a previously unknown metric
- **THEN** search finds its description and the prior handle is rejected before dispatch

#### Scenario: Collision and failure
- **WHEN** two connections advertise the same metric and the selected provider fails
- **THEN** no other connection runs and no raw provider error is exposed

### Requirement: Dated observation integrity
The Bridge SHALL validate calendar dates, decimal strings, source references, identity evidence, unit, basis, currency and publication cutoff, projecting only declared fields.

#### Scenario: Zero and disclosure
- **WHEN** an exact observation has zero value or has unknown or late disclosure under a cutoff
- **THEN** zero remains a decimal string when eligible and unconfirmed disclosures return no value

#### Scenario: Invalid or conflicting rows
- **WHEN** a provider returns malformed, duplicate or off-date observations to a single-day query
- **THEN** the Bridge rejects the result without substituting another observation

### Requirement: Local self-service
An offline CLI SHALL list and query a bounded JSON file with no credentials, external calls or executable configuration.

#### Scenario: Local input
- **WHEN** a user selects a metric and day or omits the selection
- **THEN** the CLI returns the dated result with provenance or lists the catalog respectively

#### Scenario: Invalid file
- **WHEN** input exceeds 128 KiB or contains invalid JSON
- **THEN** the command fails without echoing file contents

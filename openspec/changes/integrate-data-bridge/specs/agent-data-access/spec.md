## ADDED Requirements

### Requirement: Independent installation
Fundlix SHALL include official Data by default and support a minimal installation without it. Only enabled connections may run.

#### Scenario: User data only
- **WHEN** a user starts the minimal host with local data
- **THEN** the dependency tree excludes the SDK and the agent produces a sourced answer and chart without contacting an official source

#### Scenario: Default offline
- **WHEN** a default installation runs offline with no credentials
- **THEN** the existing sample works and no live access is granted

### Requirement: Dynamic research
The host SHALL discover, describe, query and page results without hardcoding metrics or provider tools in research, budget or progress logic.

#### Scenario: Frozen consumer
- **WHEN** a new provider metric is added with Fundlix, Bridge and prompts frozen
- **THEN** after refresh a natural-language request finds its descriptor, reads a supported series and returns a chart and traceable answer even after the official source is removed

#### Scenario: Revoked or unavailable connection
- **WHEN** an advertised capability loses authorization, exceeds budget or goes offline
- **THEN** the host reports the reason without disclosing blocked data or silently switching providers

### Requirement: Evidence integrity and migration
The host SHALL preserve committed run receipts, original units, dates, basis and identity and prevent unsupported comparisons.

#### Scenario: Conflicting or incompatible sources
- **WHEN** providers disagree or a close is offered for NAV
- **THEN** both conflicting records remain inspectable and incompatible metrics are never substituted

#### Scenario: Legacy runs
- **WHEN** existing SEC and Wind commands and old saved chart receipts are exercised
- **THEN** original results and provenance remain readable and Wind retains single-code, exchange, 31-day, suspension and request-only restrictions

### Requirement: Third-party access and optional skills
The host SHALL accept external MCP and explicit HTTP mappings and keep Skill activation separate from discovery.

#### Scenario: Third-party service
- **WHEN** an independent Python MCP or mapped HTTP API offers an unfamiliar dataset
- **THEN** authorized results are readable and unvalidated content cannot become a trusted computation input or issue receipts

#### Scenario: Provider instructions
- **WHEN** a service advertises an analysis Skill or requests permission through its metadata
- **THEN** nothing executes without separate user enablement and host permissions remain unchanged

#### Scenario: Official interoperability
- **WHEN** another MCP client connects to the official Data server without Fundlix
- **THEN** it can discover and read a documented offline sample with provenance

## Context

Depends on add-data-bridge. See its design for the agreed product decisions and #539 for cross-repository tracking. The host owns authorization, model visibility and committed receipts. Bridge owns discovery and validated source projections.

## Goals / Non-Goals

Support new sources and metrics without rebuilding consumers. Arbitrary new valuation algorithms or interactive chart shapes require separate capabilities.

## Decisions

Move vendor imports to default composition and retain explicit legacy commands. Minimal installation must omit the SDK transitively. Offer search_data, describe_data, query_data and read_data through existing intent, budget and tool admission. Page catalog and results independently. Register connection-scoped descriptors from enabled sources. Recheck identity, authorization, version and cost before dispatch and disclosure. Tool descriptions are data only.

Issue receipts from committed results inside the run. Record connection, upstream source, version, normalized redacted query, observation and disclosure dates, basis, unit and identity evidence. Keep raw MCP text readable only under host policy. Only validated structured projections may enter calculation. A provider cannot grant its own trust. Cross-check original upstream identity to avoid counting SDK and MCP access twice.

## Risks / Trade-offs

Legacy charts use Wind-specific receipts. Retain a read-only decoder for historical runs and test old captures alongside new receipts. Migrate consumers incrementally, allow rollback to old entry points for existing installations and never silently re-enable a disabled provider. Pin tested Data versions separately from the default SDK upgrade decision.

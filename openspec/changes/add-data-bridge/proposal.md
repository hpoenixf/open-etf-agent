## Why

Tracking issue: https://github.com/hpoenixf/fundlix/issues/539

Fundlix currently names Wind in research and chart code and installs the official SDK directly. A user with only local observations needs an independently usable discovery and query path before we migrate these consumers.

## What Changes

- Add a standalone read-only Bridge package inside Fundlix with an exported contract, connection-scoped discovery, explicit selection and local JSON observations.
- Prove that a new metric works with unchanged consumer code and without installing the official SDK.
- Record the broader migration in design.md. This first change delivers the provider boundary and offline CLI. Agent integration, minimal host installation, trusted receipts, vendor migrations, MCP and optional Skills require follow-up acceptance.

## Capabilities

### New Capabilities

- `data-bridge` — discover and read explicitly configured, dated observations through a portable contract.

### Modified Capabilities

None.

## Impact

Adds packages/data-bridge, a local command, examples and offline tests. Existing SDK install, SEC and Wind entry points remain compatible. No live service, credential or model is required.

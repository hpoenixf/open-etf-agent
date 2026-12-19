## Why

Issue [#539](https://github.com/hpoenixf/fundlix/issues/539) requires actual research with user data. The standalone add-data-bridge change supplies discovery and exact-day reads. Fundlix still needs independent installation, tool admission and source-neutral evidence.

## What Changes

- Compose default and minimal installations, connect Bridge to the research tool host and migrate provider-specific consumers.
- Accept explicitly enabled MCP and mapped HTTP sources. Preserve compatibility for SEC, Wind and saved receipts.
- Coordinate the official MCP Server in fundlix-data and introduce opt-in analysis Skills.

## Capabilities

### New Capabilities

- `agent-data-access` — independent research over runtime-discovered sources.

### Modified Capabilities

None.

## Impact

Packaging, tool menus, budget, result storage, charts, reports, connector configuration and the separate Data repository. No automatic paid access or trading permissions.

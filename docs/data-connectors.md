# External data connectors

`src/data/connectors.mjs` exposes a narrow adapter for explicit MCP stdio or HTTP mappings.
It returns a provider accepted by `createBridge` and a `close()` function that releases the
MCP process. Discovery is limited to the configured tool and declared capabilities.

Each declared capability must provide the bridge descriptor fields (`metric`, `title`,
`revision`, `subject`, `unit`, `currency`, and `basis`) plus `fields`, a complete mapping
from source paths to the six canonical row fields. Paths are dot-separated object keys.
No field names or units are inferred from provider metadata. Rows without all mapped fields,
multiple rows for one date, unexpected dates, and explicitly unavailable MCP statuses fail
closed. Only structured MCP output is eligible for mapping. MCP text blocks are never
considered calculation inputs.

## MCP stdio

Configure `type: "mcp"`, a `command`, an argument array, one selected `tool`, a fixed
`request` object, and one capability. The connector starts the child directly without a
shell. The MCP SDK supplies its platform default environment allowlist. Additional values must be explicitly configured in `env`. Use template strings `{on}` and `{knownBy}` in the request when values should be
filled from a bridge query. A null `knownBy` stays null. Tool discovery is performed during
open, and callers must close the returned connector.

The MCP tool must return a `structuredContent` object with an `observation` object matching
the mapped field paths. For example, map `observedOn` to `observedOn`, `value` to `value`,
and provenance to `source.provider`, `source.reference`, and
`source.identityEvidence`. Only `available` and `missing` MCP statuses are accepted.

`readUntrustedMcpText(config, request)` is a separate convenience reader for text blocks.
Its output is untrusted display material and must never be passed to `createBridge` as a
provider result or used in calculations.

## Mapped HTTP

Configure `type: "http"`, an explicit URL, `GET`, `queryParams`, `responsePath`, and one or
more mapped capabilities. The endpoint must use HTTPS. Plain HTTP is allowed only for
loopback development endpoints. URL credentials and redirects are rejected. Query values
may use `{on}` and `{knownBy}`. For multiple HTTP metrics, one parameter must be exactly `{metric}`, and the returned row must echo the selected metric in its metric field. The response is parsed as JSON, then only the configured
`responsePath` and mapped fields are read. Extra response properties, including credentials
and free-form text, are discarded.

Both transports cap response size at 1 MiB, default to a 64 KiB response limit and a 10
second timeout, and accept configuration limits up to 1 MiB and 30 seconds. HTTP request
headers are intentionally fixed to JSON negotiation, so credentials cannot be reflected
into provider rows.

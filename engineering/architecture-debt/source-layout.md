# Source layout during the debt-only cycle

This is a migration map, not a feature or release claim. Public evidence is
pinned to the 1.1.0 source tree. The first slice moves four implementation
modules out of the source root. The root count goes from 205 to 201 top-level
`.mjs` files. Existing CLI entrypoints, invocation flags, tool names and data
contracts do not change.

| Ownership | Destination family | Migration constraint |
| --- | --- | --- |
| Input adapters and triggers | `src/adapters/` | Keep provider and protocol-specific translation at its boundary. Do not expose normalized secrets, change fetch policy, or broaden access. |
| Identity, session and storage | `src/session/`, `src/storage/` | Move contracts with their callers only once synchronous/asynchronous ownership is settled. A directory move must not temporarily introduce a second active database path. |
| Orchestration | `src/runtime/` | Keep lifecycle logic together; extract behavior or alter profiles in a different commit from moving paths. |
| Execution capabilities | `src/tools/`, `src/finance/` | Group by the owning capability; domain math must not import the hosted UI or request credentials. This slice lands pure ETF comparison, plus Wind on the separate adapter side. |
| Publication and delivery | `src/publication/`, existing `src/schedule-delivery/` | Preserve publication identities and reload/cold-read behavior; importing a delivery adapter must not arm delivery. |
| Surface entrypoints | existing `src/gui/`, `src/account-ui/`, `src/guest-ui/`, existing root CLI paths | Keep documented invocation paths, accepted inputs and process contracts; root CLI paths are an intentional interface. |

For each next slice: enumerate current importers, path-bearing CLI, build,
fixtures, and deployment references; move one owner and its internal helpers;
leave public entrypoint paths in place; verify the package build plus affected
boundary tests from clean `dist/`; count pure moves by comparing old/new blob
IDs. Do not rewrite historical byte-checked artifacts or add temporary
re-exports that no published interface actually needs. If a test pins an
internal source spelling, leave that contract in place until a separate change
establishes equivalent coverage.

This slice does not claim to split the Runtime or Session, model/provider
decoupling, nonblocking storage, shorter CI wall time, or new capabilities.

The second move puts disclosure evidence, metric extraction, and report
composition together under `src/finance/report/`, and puts portfolio
look-through with its ledger implementation under `src/portfolio-ledger/`.
The root now has 197 top-level `.mjs` files. The current source catalog
points to the new report path; earlier acquisition/verification receipts
remain byte-unchanged and refer to their original commit and pathname map.
Invocations of `src/financial-report-cli.mjs`, the report demo and official
launchers, and the portfolio CLI/preview are unchanged.

The shared `calculation.mjs` is deliberately left alone: current Runtime,
tool, and result boundaries consume it and historical delivery/verification
manifests pin that name. The PDF parser/worker and financial chart files
likewise remain at prior paths until their worker loading, hosted overlays,
and exact runtime source contracts can move together.

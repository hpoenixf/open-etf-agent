# Acceptance record for #539

Fundlix baseline `1e525e4`. The independent Data checkout was based on `6adbcbd` and tested at `9484fc0`. The latter is a local build of the MCP preview. Published npm 1.1.0 is not evidence of MCP availability.

| Requirement | Evidence |
| --- | --- |
| Independent installation | Separate standard and `--omit=optional` installs. Both started the compiled Agent. Outside the repository, the minimal project returned ERR_MODULE_NOT_FOUND resolving the SDK. Default offline CLI selected 1.2345. |
| Dynamic research | Both runs below used the actual Runtime through the supported JSONL model driver. Discovery, description, exact reads and calculation used four dispatches and five rounds per run. The CLI reloads the catalog for each task. Editing configuration revokes access in an active task. |
| Evidence integrity | test/data-research.test.mjs covers decimal precision, duplicate and forged receipts, unavailable sources, cutoff-safe dates, gaps, price identity and compatibility. test/local-gui-financial-chart.test.mjs checks the existing Wind receipt on reopen. test/sec-edgar-cli.test.mjs preserves the SEC entry. |
| Third-party access | test/data-connectors.test.mjs launches independent Python MCP and loopback HTTP. Unmapped free text cannot supply a computation receipt. Skill instructions require an operator-approved ID and content hash. |
| Official interoperability | Installed both local tarballs in a clean directory and used the MCP SDK over stdio. Default catalog exposed four synthetic series. The explicit public option added SOFR as a fifth series without changes to host code. |

## Frozen consumer and external model

The input was “请从可用目录查找「晨潮」的港口净到货量，核对 2026-12-14 至 2026-12-17 的每日数值和首尾差额。说明来源、缺失日和数据性质，并给我趋势图。” The UTF-8 file with trailing newline had SHA-256 `540634130c061acb6d5190d3f076c30cbebf2f380a2564fcb5b23e2f3ccd0f8b`.

The standard and minimal trees were checked before and after using `find dist/src dist/packages -type f | LC_ALL=C sort | xargs shasum -a 256 | shasum -a 256`. Both stayed at `b64789519894194b6cd9436327878eeabf0a13d9b110456bea1561bbbb370f55`. A provider file was created after freezing with metric `harbor.a332c901-78ef-4f97-b377-556339fdb390`. It does not appear in the implementation or prompt.

An external Codex model selected calls interactively from the returned tool definitions, with no prewritten answer or scripted selection. The driver was configured for gpt-6-luna. The Runtime identifies this gateway as local-stdio and does not attest the resolved model ID. This exercise did not call a separately configured paid model API.

| Installation | Run | Daily values in tonnes | Endpoint difference |
| --- | --- | --- | --- |
| Standard with official fixture enabled | run-l35Ngh | 196.72, 0, missing, −88.31 | −285.03 |
| Minimal, only the independent provider | run-y04Ddh | 196.72, 0, missing, −88.31 | −285.03 |

Both answers cited synthetic records and preserved the missing day. Neither run showed an unknown effect, partial effect, log error or hook error. Playwright in Chrome checked the generated HTML at 390 and 1240 pixels. Both views had three plotted observations and one connecting segment. The missing day broke the line. The phone view retained a horizontally scrollable source table without page overflow. This verifies the Agent report, not an additional desktop connection settings panel.

## Real data and limits

The locally packed Data server with `--public-sofr` returned 4.4 percent for 2025-01-02 from the [New York Fed](https://markets.newyorkfed.org/api/rates/secured/sofr/search.json?startDate=2025-01-02&endDate=2025-01-02). The source omitted disclosure day, so no historical disclosure claim is made. The Wind and SEC checks used fixtures. No paid source was queried.

Eight isolated Runtime shards finished with 2,564 passes, 266 skips and zero failures after reruns. The shards used supported Node 24.24.0 and 26.15.1 environments. Platform transport tests require exactly 26.15.1. The default package test was updated to assert the optional lockfile pin. The final targeted Node 26.15.1 run, including the later revocation case, passed 79/79. The Data repository passed 53/53 tests, package verification and seven pinned SEC compatibility tests. Skipped database and environment-dependent tests are not counted as passes.

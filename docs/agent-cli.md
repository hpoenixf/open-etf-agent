# Agent CLI: a model-and-tool loop without a workspace

Start with `npm run agent` for an offline document comparison, or `npm run agent -- --case skill-mcp` for a real local stdio MCP subprocess. Check the outcome's `status`, `receipt`, and run directory. Read the timeline with `npm run agent -- --observe <directory>`; observing doesn't run the task again. Use `npm run workspace` for the browser-based research product. With no flags it opens a loopback-only offline project at `./research-example`; pass `-- --project <dir>` for an explicit project.

Use `npm run -s agent -- --observe <directory> --summary` for a read-only text summary. It reports the recorded root outcome (`unrecorded` without a root finish), whether a root file save was recorded, and the number of `tool_result` records across the timeline. A child finishing does not establish the root outcome. Omit `--summary` for the original JSON.

For your own question, use the **driver mode**. The CLI does not choose a model or load any account; a parent process, your own model adapter, or a handwritten script supplies proposals. The CLI does not pass credentials or open a network connection. Here is a complete two-turn POSIX example:

```sh
printf '%s\n' \
  '{"kind":"calls","calls":[{"id":"read-one","name":"mcp_read_page","arguments":{"documentId":"atlas-a","page":1}}]}' \
  '{"kind":"final","text":"The local reader finished."}' |
  npm run --silent agent -- --task "Read the first page of Atlas A" --fixture-mcp
```

Stdout is a stream of JSON lines. Each `{"type":"model-input","messages":[...],"tools":[...]}` expects **one** proposal on stdin. Use the offered tool schemas. A driver can inspect the returned tool results before choosing its next proposal. A final proposal is `{"kind":"final","text":"..."}`. The last line is `{"type":"result","result":{...}}`; only a completed run exits with status 0. A rejected tool proposal does not execute. An input stream that closes before a final is not a successful answer. Each input line is limited to 128 KiB. The Runtime also enforces its round, tool, and deadline limits.

The initial host exposes document-fixture reading, arithmetic, and saving a local Markdown report. `--fixture-mcp` adds only the project's allowlisted reader; this is not an arbitrary remote MCP launcher. The final text above is scripted, not proof that a real model understood the page. To see source-cited publication, run the built-in `skill-mcp` case and compare its receipt hash to the actual `report.md` bytes.

**Two entrances, one Runtime.** The example suite, driver, and product share the same execution loop; no second agent engine or GUI service is needed by the CLI. Source and dependencies still ship in one package. Persisted protocol contracts are shared. Real holdings, daily-report delivery, account management, and the hosted deployments are not exposed by this CLI. New reusable Runtime mechanisms belong on the Agent CLI path as well as the product path; private business-specific features stay in the workspace.

## Verify the no-key MCP report receipt

The `skill-mcp` case runs offline on a public synthetic fixture: no key, provider call or GUI. From a checkout with dependencies installed (`npm ci`), run it into a disposable directory and keep the JSON it prints:

```sh
DIR="$(mktemp -d)"
npm run -s agent -- --case skill-mcp --output "$DIR" > "$DIR/result.json"
```

The JSON records the run's `directory` and a `receipt.sha256` for the saved `report.md`. Recompute that hash over the report bytes with Node — no OS-specific hash utility — and compare:

```sh
node -e '
const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const result = JSON.parse(readFileSync(join(process.argv[1], "result.json"), "utf8"));
const report = readFileSync(join(result.directory, "report.md"));
const actual = createHash("sha256").update(report).digest("hex");
console.log("receipt:", result.receipt.sha256);
console.log("report.md:", actual);
console.log("match:", actual === result.receipt.sha256);
if (actual !== result.receipt.sha256) process.exit(1);
' "$DIR"
```

Expected output ends with `match: true` and exit status 0. Equal hashes prove the `report.md` on disk is byte-for-byte the file the receipt was issued for; they say nothing about whether the report's claims are correct. Delete the disposable directory when you are done: `rm -rf "$DIR"`.

# Local research workspace

The desktop and mobile browser workspace is a **local, single-operator offline demo**. It uses the existing Research Project, Worker and Publication paths. Conversation provides read-only access to the first-question title and original input for the browser views. The browser receives no provider configuration or credentials.

## Start

Use Node 26.15.1–26.x and the locked dependencies. Point the GUI at a new directory for its synthetic demo. Choose a path with no symbolic links, including its parent directories. To reopen the same workspace, reuse the directory and port. The GUI accepts only its own offline Project configuration. The application state
uses PostgreSQL even with the synthetic sources; no model key is needed.

1. Follow [Prepare a new project](hosted-project-postgres.md#prepare-a-new-project)
   to provision an isolated runtime database and restricted login, and apply
   the base schema from your checkout (or the corresponding release archive).
2. Set `OPEN_ETF_AGENT_RUNTIME_STORE=postgres` and provide
   `OPEN_ETF_AGENT_RUNTIME_DATABASE_URL` from your secret store. Use a fresh
   Project directory. The Workspace, including its standalone scheduled
   worker, rejects a missing, unreachable, or unqualified PostgreSQL
   configuration. It never reopens a former SQLite Project as an empty new
   database. Leave old data and deployment configuration intact.
3. Start the Workspace:

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run workspace -- --project ./test-output/local-gui --port 4179
```

Open the exact `http://127.0.0.1:PORT` origin printed by the command. Create a conversation, choose the fee or tracking synthetic ETF source, and enter a question. The script reads only the selected pinned original and constructs a labeled persisted report. It does not interpret the question, evaluate investments, access external data, call a model, or incur provider fees. Select **核对来源 [1]** to read the saved source. Reload the page or stop/restart the process with the same directory to see the same completed turn and source. The GUI never dispatches work from a read. It stops cooperatively on SIGINT/SIGTERM and never automatically starts a new Run after reload.

Desktop shows History, conversation and source evidence; phone layout uses a collapsible History panel and a source sheet. Search conversations by the displayed first question or conversation ID, reuse a past question as an editable draft, and copy or download the exact saved report as Markdown. Report download does not start new work. Draft questions and source selections stay in this browser, separated by Project and conversation. To keep drafts across stopping and restarting the server, keep the exact origin, for example by adding `--port 4179`. They do not sync with another browser or device. Projects are private to this local process/OS user; do not publish the port, proxy it, or share the directory. Use one GUI process per Project. The browser separately records the Project-scoped retry envelope in session storage until acknowledged, to preserve the original message ID and payload after a missing response. A draft never replaces that envelope; any legacy envelope without a Project identity is never retried automatically or adopted by the new GUI. The backend stores conversation identity, Run, output and source proof.

The independent `npm run agent` terminal entry needs neither PostgreSQL nor a
model key for its Loop, Tool, and local MCP exercises.

## Development

```sh
node --test test/local-gui.test.mjs
npm run build
```

The local HTTP unit suite exercises the existing host adapter. For actual
PostgreSQL startup and a cold read of the original report, use the separate
disposable gate in `scripts/acceptance/v118-postgres.sh`.

`local-gui@1` is a thin host view, not a new runtime or a replacement for Reader. The HTTP routes bind to loopback, strict Host and Origin; allowed same-origin mutations carry only a local conversation/message identity, typed action, or an explicit synthetic-manifest selector. The report download is an allowlisted read of the verified saved report, not a general file route. Raw source/report text is rendered as text. There is no public login, raw path/file route, upload, provider selection, private plugin import, runtime replacement, domain/DNS deployment, or extra dependency. The [release evidence](verification/v039-release.md) records desktop and narrow-width browser checks.

A separately configured [real-model loopback preview](local-gui-live.md) uses a separate Project; the OpenCode Go owner profile accepts freeform questions without a source picker. It is not enabled by the command above.

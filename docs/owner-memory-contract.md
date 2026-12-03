# Managed owner memory — v1.0.35 candidate

This extends `wip/dot-owner-memory-contract` at
`81f520a9be85b74ce64de75f6f8b57cbd072a72e` on the common main base
`7f2c9676e4505493617a1d62719f165d14b841f3`. The existing v1.0.34 WIP is
unchanged. This is a CLI/API candidate; no hosted GUI, deployment, or live
embedding/model quality is claimed.

## Storage and provenance

`createOwnerMemoryStore` continues to own `owner_memory_records`. The additive
`ownerMemorySchema` adds logical source metadata and `owner_memory_revisions`.
Existing rows retain their version and text. Their source and original creation
time remain unknown; migration does not fabricate either. A new manual record has
an explicit manual source. A trusted conversation importer may supply a logical
conversation reference and a short label through the store API, after validating
that source's owner. HTTP and CLI clients cannot assert a conversation origin.

Create/update and the corresponding revision are a single SQL statement. Updates
compare the expected version again after embedding. Delete increments the version,
removes current text/vector/embedding-space, and scrubs body/source from every old
revision atomically. A delayed update cannot restore a deleted record. Revision
metadata remains for reconciliation; deleted text is not available through source,
history, list or recall.

The host must provision PostgreSQL with pgvector and apply the exported additive
SQL using its migration role. Application code never creates extensions or applies
schema automatically. Changing the pinned embedding space excludes old vectors
from recall until the host explicitly reindexes them.

## HTTP contract

Mount the existing `createOwnerMemoryHandler` behind the authenticated Owner
gateway. `resolveSession(request)` must return the gateway's verified `role` and
`workspaceId`. Never derive these from request bodies or unauthenticated headers.
Guest/anonymous access returns 404 without reading the store. Every write requires
an exact trusted Origin and JSON Content-Type. Responses use `Cache-Control:
no-store`; failures do not expose PostgreSQL or provider error bodies.

| Method and path | Request | Response |
| --- | --- | --- |
| `GET /api/owner/memories` | — | `{memories:[...]}` (up to 200 recent active records) |
| `GET /api/owner/memories/:id` | — | Current record, version, content hash and logical source |
| `GET /api/owner/memories/:id/source` | — | `{id,version,source}`; no raw source text |
| `GET /api/owner/memories/:id/revisions` | — | `{revisions:[...]}` (up to 200 revisions, newest first) |
| `POST /api/owner/memories` | `{body}` | 201, created record at version 1 |
| `PATCH /api/owner/memories/:id` | `{body,version}` | Current updated record, or 409 stale/missing |
| `DELETE /api/owner/memories/:id` | `{version}` | 204, or 409 stale/missing |

A deleted record's detail/source/history endpoints return 404. Foreign-owner IDs
have the same absent result. Additional fields such as `workspaceId` or `source`
in an HTTP write are rejected. Bodies are limited to 8 KiB and HTTP payloads to
12 KiB, retaining the earlier WIP's explicit bounds.

## CLI

The CLI is a trusted local operator interface. Its workspace is supplied by a
host-owned configuration file, not an untrusted remote request. No network server
or second authentication mechanism is created.

```sh
node src/owner-memory-cli.mjs --help
node src/owner-memory-cli.mjs schema
node src/owner-memory-cli.mjs list --config host.json
node src/owner-memory-cli.mjs create --config host.json --body-file preference.txt
node src/owner-memory-cli.mjs get --config host.json --id UUID
node src/owner-memory-cli.mjs source --config host.json --id UUID
node src/owner-memory-cli.mjs history --config host.json --id UUID
node src/owner-memory-cli.mjs update --config host.json --id UUID --version 1 --body-file revised.txt
node src/owner-memory-cli.mjs recall --config host.json --query-file question.txt
node src/owner-memory-cli.mjs preview --config host.json --query-file question.txt
node src/owner-memory-cli.mjs delete --config host.json --id UUID --version 2
```

`host.json` uses `schemaVersion: "owner-memory-host@1"`, a trusted `workspaceId`,
a `databaseEnv` naming the environment variable containing the database connection
string, and `embedding: {kind:"local",mapping,profile}`. Mapping and profile use
the existing pinned `local-embedding-runtime@1` / local model contract. No secrets
are accepted in the file format or written into command arguments. The CLI
synthetic-test binding exists only for explicit fixture runs with
`OPEN_ETF_OWNER_MEMORY_SYNTHETIC=1`; it is not a semantic embedding model.

## Trusted model-input integration

The supported public integration is `createOwnerMemoryContext` plus the existing
`submitRun` / `run` API and Session. This candidate does not silently enable recall
inside a public-data-only research-project configuration or a hosted GUI factory.
The trusted Host supplies personal-data admission for the selected model route.

```js
const ownerMemory = await createOwnerMemoryContext({
  store: memoryStore,
  session: verifiedOwnerSession,
  query: conciseRecallQuery,
  personalDataApproved: admittedPersonalData,
  temporary: temporaryConversation,
});
const options = {
  ...existingAuthorizedRuntimeOptions,
  ...(ownerMemory ? {workingInput: {...existingAuthorizedRuntimeOptions.workingInput, ownerMemory}} : {}),
};
await submitRun(options);
await run(options);
```

Guest, temporary and unapproved personal-data contexts return `null` before any
store I/O. Recall is bounded to five current records. The pinned local worker's
512-byte query limit is preserved; oversized queries are marked unsupported,
not silently truncated or sent to another provider.

The context's `binding` contains only scope digest, embedding identity, selected
record IDs/versions/content hashes and recall status. Session validates the exact
shape and freezes it with the existing Run definition. Before a real model
reservation, Runtime rereads those identities and builds a separate typed system
envelope. Memory is never appended to the original user question or folded into
an untraceable compaction summary. Superseded/forgotten entries disappear from
future inputs, including recovered cached projections. A new conversation's new
selection uses edited values. Database failure or insufficient input capacity
only withholds memory and reports its status; ordinary answer delivery continues.

A restarted Host reconstructs the context with the **saved**
`definition.config.workingInput.ownerMemory` as `selection`. It must reuse the
same verified owner scope and embedding binding, and the original Run's model
admission. It must not rerun recall to replace a frozen selection during recovery.
The strict Session Responses profile accepts an owner-memory-only working input;
its existing restrictions on file-memory and compaction remain in force.

Memory is advisory context. It does not establish financial facts, current
holdings, source evidence, user consent for new tools, or investment authority.
Already delivered original text and past dispatches are not rewritten by deletion.

## Reproduce the focused qualification

Use Node 26.8.1–26.x and the repository's locked dependencies. The complete
qualification creates its own local disposable PostgreSQL cluster, uses only
synthetic data, runs the direct core tests and one HTTP/CLI/Session lifecycle,
and removes the cluster afterward:

```sh
OWNER_MEMORY_PG_BIN=/absolute/path/to/postgresql/bin \
  node scripts/acceptance/v135-owner-memory.mjs
```

The supplied PostgreSQL installation must already contain pgvector. The script
accepts no remote or production database URL. The lifecycle includes migration
from the previous WIP's actual table shape, source/revision readback, wrong-owner
and Guest denial, optimistic conflicts, process restart, a frozen Session resumed
after deletion, and a late embedding racing a committed deletion.

Core-only execution:

```sh
node --test test/owner-memory-contract.test.mjs test/owner-memory-runtime.test.mjs
```

Actual result and remaining integration boundary are recorded in
`engineering/v135-owner-memory.md`. No raw logs or real memory data are committed.

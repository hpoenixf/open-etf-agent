# The PostgreSQL account Workspace

The supported account CLI uses PostgreSQL for identity and mounts only previously prepared PostgreSQL Workspaces. All three commands require explicit PostgreSQL configuration. The former SQLite account adapter and candidate launcher have been removed. Old SQLite `stateDir` configuration is rejected, not converted. This is the account slice of [#218](https://github.com/hpoenixf/open-etf-agent/issues/218), not a live cutover or data migration. Keep previous stores intact.

## Roles and identity

Better Auth remains pinned to 1.7.27 with its [native PostgreSQL adapter](https://better-auth.com/docs/adapters/postgresql). Configure a fixed HTTPS origin, a private auth secret file, a private file containing the PostgreSQL DSN and a fixed UUID (`storeId`) for the selected identity store. The UUID is not a user's identity or a credential. Use TLS with verification for remote TCP, or a dedicated private Unix socket. Never pass passwords or DSNs in command arguments, logs or repository files.

For qualification, use a disposable account schema `open_etf_account`. The operator pre-creates the empty schema with a dedicated migration owner. Use separate principals for migration, sign-in/sign-out and offline provisioning, with no access to `open_etf_runtime`. The test includes the exact role grants. Keep the cookie, session, logout and database-backed throttle policies unchanged. There is no public signup or account relinking.

## Prepare before serving

From a source checkout with the locked app and Better Auth sidecar installed:

```sh
node src/account-cli.mjs migrate --config /absolute/private/migrate.json
node src/account-cli.mjs provision --config /absolute/private/provision.json
node src/account-cli.mjs serve --config /absolute/private/serve.json
```

Each config is a mode-0600 JSON file. The common keys are `origin`, `secretFile`, `databaseUrlFile` and `storeId`; use the matching role's DSN file for each action. `migrate` accepts only the common keys. It prepares the schema and the store binding in one transaction and refuses nonempty or already bound schemas. It neither loads old data nor runs automatically. `provision` adds `name`, `email` and `passwordFile`. It is only an offline operator command and returns the verified opaque subject and its deterministic Project basename.

`serve` instead adds `projectRoot`, `port` and `owners`. Each owner entry has exactly `subject` and `projectId`, which the operator pins from the existing stores. Preserve the directory computed from the original account subject and the original immutable Project UUID. The Workspace runtime role and configuration come from `OPEN_ETF_AGENT_RUNTIME_STORE=postgres` and `OPEN_ETF_AGENT_RUNTIME_DATABASE_URL`, separately from authentication. No browser request can supply these settings or choose a Project path.

Before listening, the server checks the store UUID, requires already provisioned credential subjects, and verifies every pinned existing Project and its PostgreSQL registration. It does not initialize a missing Project, change its configuration or install its database schema. This mounts the restricted fixture Workspace profile only, with no provider credentials or scheduler. Removing a subject from the operator pins excludes it on restart even if it has an otherwise valid session. Guest remains separate.

## Qualification

In a clean Node 26 install, run the existing pinned sidecar installer (`node scripts/install-account-deps.mjs`). With an installed PostgreSQL 17+ and an owned test directory, run:

```sh
OPEN_ACCOUNT_TEST_PG_BIN=/absolute/path/to/postgres/bin \
  node --test --test-concurrency=1 \
    test/account-postgres.test.mjs test/account-site.test.mjs test/guest-site.test.mjs
```

The account qualification initializes and destroys its own loopback-only cluster with unique test passwords. It does not accept an existing database URL. The dedicated CI job does not skip PostgreSQL. The suite executes the actual canonical commands, verifies missing or wrong configuration does not open a listener, and checks distinct users, the original report after restart, durable logout and Guest isolation. The account HTTP boundary only accepts already-mounted, explicitly pinned Workspaces. Offline HTTP tests inject disposable fixture Workspaces before listening; this is not a SQLite account mode.

A real deployment still needs a separate decision and proof that identities, sessions, authorization, original Projects and private data remain intact. Do not apply these setup commands to an existing account store.

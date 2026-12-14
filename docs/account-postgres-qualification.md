# PostgreSQL account backing: isolated qualification

This is a candidate for [#218](https://github.com/hpoenixf/open-etf-agent/issues/218), not a hosted login cutover. It does not change `account-cli serve`, its routes, the Workbench owner adapter, Guest, or any existing account. No data transfer is provided. Do not prepare an existing deployment using these instructions.

## Roles and store identity

Better Auth remains at the lock's 1.7.27 and supports a native [pg Pool](https://better-auth.com/docs/adapters/postgresql). The adapter accepts a fixed HTTPS origin, the existing private auth secret format, an owner-only absolute file containing the account PostgreSQL DSN, and an explicit UUID for the expected identity store (`storeId`). Keep the selected UUID constant after preparation. It is not a user's ID or a credential. Reject a missing or mismatched binding; do not initialize from the server.

Instantiate the candidate only against a disposable account schema `open_etf_account`. The bootstrap operator pre-creates the empty schema with a dedicated migration owner; the migration itself accepts no elevated role and only a fresh schema. Grant no access to `open_etf_runtime`. Use separate principals for migration, server sign-in/sign-out, and offline provisioning. Use TLS with verification for remote TCP, or a dedicated private Unix socket. Never pass secret or DSN bytes in flags, logs, generated repository files, or fixtures.

The explicit `preparePostgresAccountDatabase` operation applies the pinned adapter's compiled schema and exact store binding in the same transaction. The schema owner alone performs this. `openPostgresBetterAuth` only reads the pinned schema and verifies the store. `provisionPostgresOfflineAccount` is not an HTTP handler; it reads the new subject back from `"user"` before returning. Preserve all current operator-auth semantics: no public signup, no ID override, no account relinking, secure host-only cookie, database-backed throttle, existing subject-derived directory, immediate logout verified against the store. The regression test describes the role grants in executable SQL.

## Qualification

From a clean Node 26 install, use the existing pinned sidecar installer (`node scripts/install-account-deps.mjs`). For a disposable real PostgreSQL 17 test with an existing local installation and an owned temporary path:

```sh
OPEN_ACCOUNT_TEST_PG_BIN=/absolute/path/to/postgres/bin \
  OPEN_ACCOUNT_REAL_TEST=1 \
  node --test --test-concurrency=1 test/account-postgres.test.mjs test/account-site.test.mjs
```

The new test initializes and destroys its own private cluster on a new loopback port, with unique SCRAM passwords and no Unix listener. It does not accept a pre-existing DB URL. Test with real owner, sign-in, and provision principals, no egress required. The old account regression continues to exercise the pre-existing fixture entrypoint until the product path is separately switched.

Not yet qualified: switching an existing site, transferring active identities/sessions/authorization, and rollback over a real deployment. The preserved SQLite file is not disposable merely because the new adapter works.

## Explicit authenticated Workspace candidate

The new launcher is separate from the old account server. It only serves the existing fixture/research Workspace profile; it injects no provider credentials, changes no scheduler, and is not an existing site's cutover. In an isolated validation environment, pre-provision the users and their individual PostgreSQL Workspaces using the existing operator paths. Keep each subject's original `accountProjectBasename(subject)` directory and persisted Project UUID. Do not point this launcher at a legacy or empty directory to convert it.

Use a mode-0600 JSON configuration with exactly `origin`, `projectRoot`, `port`, `secretFile`, `databaseUrlFile`, `storeId`, and `owners`. Each entry in `owners` is an explicit operator pin with exactly `subject` and `projectId` from the pre-existing stores. A Project path is never a configurable owner override. Pins are not learned from browsers and do not create a second persistent registry. Trusted process configuration still supplies `OPEN_ETF_AGENT_RUNTIME_STORE=postgres` and `OPEN_ETF_AGENT_RUNTIME_DATABASE_URL` for the independent Workspace runtime role. The auth and runtime roles must not be interchangeable.

```sh
node src/account/postgres-cli.mts serve --config /absolute/private/path
```

Before listening, it verifies the exact identity-store UUID, the already provisioned credential subjects, every selected Workspace's existing PostgreSQL registration, and matching immutable Project identifiers. There is no new-user signup or empty Project fallback; missing or mismatched binding stops startup. Mounted requests may only select the Project derived from the currently validated session subject. Removing a subject from the operator pin file and restarting excludes it even if an otherwise valid auth session still exists. Existing cookie/login/logout policies and the separate Guest path do not change.

The real PostgreSQL test includes the actual launcher, a preserved synthetic report hash after restart, and cross-account/Guest-request rejection. Connection failures and invalid/missing pin configuration leave original stores unchanged. A deliberate live migration of identities, schedules or private content remains outside this candidate.

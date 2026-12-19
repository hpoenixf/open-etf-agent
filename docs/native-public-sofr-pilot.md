# Native Web: optional single-day SOFR pilot

This experimental profile is an explicit opt-in, not the default public GUI or
account mode. It supports one New York Fed SOFR observation on the date pinned
in the launch configuration. It requires a **new, isolated Project** with an
authorized Astra Responses credential supplied by the host. Never publish or
reverse-proxy this loopback listener and do not run it under the account
fixture or the scheduled worker. It does not change the original text-only
Astra and offline profiles.

```json
{
  "gateway": {
    "provider": "openai-direct",
    "protocol": "responses",
    "endpoint": "https://api.openai.com/v1/responses",
    "model": "gpt-6.3-astra",
    "apiKeyEnv": "ETF_OPENAI_API_KEY",
    "maxOutputTokens": 512
  },
  "limits": { "model": 2, "maxRounds": 2, "tool": 1, "maxTools": 1 },
  "publicSofr": { "profile": "astra-public-sofr@1", "requestedOn": "2025-01-03" }
}
```

Follow the [hosted PostgreSQL setup](hosted-project-postgres.md) for a separate
disposable Stage database, an unprivileged runtime role, and a fresh synthetic
Project. The process requires `OPEN_ETF_AGENT_RUNTIME_STORE=postgres` and the
isolated runtime connection in `OPEN_ETF_AGENT_RUNTIME_DATABASE_URL`. A new
Project directory alone does not isolate PostgreSQL. Do not inherit production
environment files or database settings; have the approved Stage host supply the
database connection and model credential without putting either value in JSON
or on the command line.

From the installed archive, run `node dist/src/gui-cli.mjs --project <isolated-project> --role web --live-config <json>`.
In a source checkout, run the standard build first and use `node src/gui-cli.mjs`
with the same arguments. The UI asks for consent. The loopback API uses
`POST /api/conversations/:id/messages` with `approveLive: true`, an empty
`sourceId`, and a question containing the approved date. When the original
settles, read the existing `/body` and `/sources` endpoints for this message.
`/sources` exposes only the checked same-Run public observation and its status,
not raw provider content or credentials. Missing does not become zero; an
unknown dispatch or stopped trial is not retried automatically.

Verify without providers using
`node --test test/local-gui-public-sofr.test.mjs test/native-public-sofr-contract.test.mjs`
after `npm run build`. The tests use a native Web listener, synthetic model
responses, and a controlled transport for Data's actual decoder. They do not
prove model quality, connection to an external provider, or readiness for
staging or production. A genuinely live pilot separately needs approved Stage
credentials, validated network access and independently observed original
response and source from the same Run.

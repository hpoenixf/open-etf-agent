# Owner Home recommendations

This is an **opt-in integration**, not a running service. The default Workspace does not generate recommendations or call a model on page load. No hosted deployment, real account data or provider credential is included.

## Wiring

1. Install the feed schema once as a migration owner using `homeRecommendationMigration` in [postgres.mts](../src/home-recommendations/postgres.mts). The feed connection needs SELECT, INSERT and UPDATE only on that table. Keep it separate from the restricted daily ledger client. Pass `createPgRecommendationStore(pool)` to both the background job and Web host.
2. In the existing background service, call the function returned by [createRecommendationWorker](../src/home-recommendations/engine.mts) with the trusted owner/workspace scope and IANA time zone. There is no new timer. Default local slots start at 08:00 and 20:00. Multiple ticks share one claim per slot. A failed or uncertain call is not replayed; the last two completed batches remain readable.
3. Supply `authorized`, `readContext` and a tool-free JSON `model` adapter. Pass only approved summaries, never raw transcripts or account data. Read daily definitions with `await daily.scheduleSnapshot()`; project its rows into short task descriptions, and return the **same snapshot's** `scheduleSetHash` alongside them. An absent or stale hash prevents new task creation. The first request generates 30 candidates. The selector receives updated topic and task summaries, removes duplicates by intent, and returns 0–15 unique IDs. The host never fills missing slots.
4. In the authenticated, freeform Web process only, pass `homeRecommendations: {store, resolveSession}` to `createLocalGuiWorkspace` with `processRole: 'web'`. The host must authorize access to that exact project on every request and resolve the same owner and workspace as the worker. The browser cannot choose either ID.

## User flow

The home screen fetches one selected batch, cycles three cards at a time locally and can switch to the previous batch. The full prompt is visible before sending. A chat uses the normal composer. A scheduled action opens the standard editor and requires an explicit save. Neither reading nor selecting a card schedules work automatically.

The consume endpoint checks the actual admitted message or saved task, including its ID and prompt. Cancelling or failing a save does not consume a card. The daily writer checks task changes inside its existing lock. After a conflicting edit, wait for a fresh selection or use the regular task editor. The feed is not a substitute for task or conversation history.

## Offline checks

- `node --test test/home-recommendations.test.mjs` uses scripted responses. It verifies the selector inputs and output contract, not a live model's judgment.
- `bash scripts/acceptance/home-recommendations-postgres.sh` creates an isolated PostgreSQL 17 Docker fixture with an unprivileged test role. It never targets an existing database.
- Set `GUI_HOME_PLAYWRIGHT` to a local Playwright module and `GUI_HOME_CHROMIUM` to a Chromium executable, then run `node --test test/home-recommendations-owner-e2e.test.mjs`. This uses a synthetic local owner, loopback only and a mocked model transport.

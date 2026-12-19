# Private portfolio lifecycle CLI and read-only conversation tools

The standalone ledger adds private immutable import versions, explicit anomaly review, dated comparisons and a read-only conversational adapter. All example account identifiers and amounts under `fixtures/portfolio-ledger` are synthetic. The implementation never fetches account balances or sends holdings to a model.

Use a [supported Node.js version](../README.md#quickstart) and the repository's locked installation. After `npm run build`, the same entry is `node dist/src/portfolio-ledger/cli.mjs`. Run `node src/portfolio-ledger/cli.mjs help` for all commands. Keep the store outside this checkout, with mode 0700; input, review and composition files require mode 0600 and must belong to the local OS user. The CLI has no owner/visitor override flag.

## Fresh PostgreSQL store (single operator)

The persistent ledger needs a dedicated non-owner PostgreSQL role and a fresh schema. For a new installation, a database administrator runs:

```sh
psql -X -v ON_ERROR_STOP=1 -v portfolio_role=YOUR_RUNTIME_ROLE \
  -f scripts/deploy/postgres-local-portfolio.sql
```

Point `OPEN_ETF_AGENT_PORTFOLIO_DATABASE_URL` at that database using the runtime role (not the schema owner). Do not put a password in shell history. The CLI never installs the schema itself. Its private local `--store` directory holds an identity, not the holdings; the same directory, owner/workspace and database are required to reopen the ledger. A new directory at the same path starts empty. This is not a cross-host identity or shared, multi-tenant login. No migration or SQLite fallback is provided: do not point the new CLI at an old store. An old database or sidecar is left untouched.

If you only want to try Fundlix without a database, use `npm run agent -- --case document-compare`; that demonstration does not persist a portfolio.

## Import and review

The input is `portfolio-import@1`: a holdings date, currency `CNY`, a portfolio completeness flag, and distinct accounts. Each account declares whether its position list is complete and its statement total in integer cents or null. A position records its six-digit fund code, allocation bucket, decimal share count or null, NAV or null, NAV date or null, and statement value in integer cents or null. Shares and NAV accept up to eight decimal places. They are never stored as binary floating-point amounts. The previous `fund-valuation-statement@1` input is accepted through its original validator, with missing shares/NAV explicitly flagged.

1. `preflight --store /private/ledger --input /private/statement.json` stores a draft and returns its input SHA, reconciliation and every anomaly. It does not create a current portfolio.
2. Inspect the draft and its source locally. Correct source errors and preflight again, or explicitly acknowledge every listed anomaly. A statement total mismatch is an error; it cannot be waived.
3. `review --store /private/ledger --draft DRAFT --hash INPUT_SHA --ack /private/review.json` accepts an exact `{"acknowledge":["CODE:account/fund", ...]}` list and returns a review SHA. An empty anomaly list still requires explicit review with `[]`.
4. `confirm --store /private/ledger --draft DRAFT --hash INPUT_SHA --review REVIEW_SHA` atomically creates the immutable version. Repeated or concurrent confirmations return that version. Two separately reviewed drafts of identical normalized content also produce one version.

Drafts expire after 24 hours by default; the trusted host may configure 1 ms–7 days. `cancel` cancels a pending/reviewed draft. Confirmed historical versions are not deleted or overwritten. A new import for the same date has a new revision. Importing an old date cannot move the latest portfolio backward. Selection by `--as-of` uses the newest confirmed snapshot on or before that date; the result always exposes the actual snapshot date. `--version` selects the exact historical revision.

## Read, compare and trace

`overview`, `history`, `audit`, `compare --before YYYY-MM-DD --after YYYY-MM-DD`, and `look-through --composition /private/compositions.json` work across fresh processes. Each position points to an immutable version ID and `account/fund` row. The SHA identifies the canonical normalized input, not the original file's byte encoding. Original private files remain the operator's records.

Known statement values reconcile exactly to supplied account totals. Missing values remain null even when shares and NAV would allow a computed estimate. An incomplete portfolio exposes a separately named known-value allocation and never claims complete portfolio weights. Missing NAV does not erase a known statement amount, but blocks unsupported valuation attribution.

The comparison uses opening NAV for share changes and closing shares for NAV changes:

`statement change = (closing shares − opening shares) × opening NAV + closing shares × (closing NAV − opening NAV) + residual change`.

Each contribution is rounded to integer cents; the explicit residual closes the equality. Both dates and all original values remain in the evidence. A share change does not prove a purchase, sale, transfer or cash flow. If a position/account is absent from a declared complete snapshot, its balance is known zero. Absence from an incomplete snapshot remains unknown. Newly opened positions without an opening NAV retain an exact statement delta but unknown attribution. Currency conversion, corporate-action attribution, transaction-ledger matching and NAV downloads are outside this local statement contract.

## Fund and industry look-through

Composition entries record fund code, period end (`asOf`), public availability date (`disclosedOn`), source identifier and weighted constituents. Constituents may carry an industry ID. Historical queries only use disclosures both dated and available by the holdings date; later restatements do not leak backward. Overlapping funds are aggregated before calling the v1.0.14 look-through projector. Missing funds, undisclosed fund weights and unknown industries remain visible. They are not normalized away. Weights on incomplete portfolios explicitly use the known-value slice and `totalPortfolioWeightsAvailable: false`.

## Conversation and host integration

`query --question "2030-01-31 到 2030-02-28 持仓变化"` returns Chinese factual text, structured values and version/row evidence. Other bounded queries include total value, a six-digit fund code, industry/constituent exposures, one historical date and version history. Unsupported questions request clarification. Import/trade/write requests remain read-only.

The host creates `createPortfolioLedger({directory,ownerId,workspaceId,authorize})`. `authorize(context)` must resolve a trusted authenticated owner, matching both fixed owner and workspace, with portfolio access. All operations check authorization before touching the store or composition reader. `createPortfolioConversationTool({ledger,readCompositions})` exposes only the read tool; a model cannot choose a path, principal or confirmation. A private GUI should use the same calls and authenticated context. No private GUI or production service is included here.

## Acceptance and handoff

With native PostgreSQL server binaries installed (`pg_config --bindir` or an explicit `OPEN_ETF_TEST_PG_BIN`), run `node --test test/portfolio-ledger-*.test.mjs`. It starts temporary localhost-only PostgreSQL clusters with disposable restricted roles. This uses synthetic data, actual PostgreSQL transactions, new CLI processes and eight competing confirmers. The acceptance includes disordered dates, duplicate content, same-date corrections, missing NAV/values, overlapping funds, unchanged old reads, scope rejection before I/O and damaged-store refusal. It does not claim a real user's accounts, hosted authentication, a PostgreSQL migration or production rollout. Merge validation must bind the tool to the selected real owner/workspace and verify a denied visitor plus historical query on its persistent store.

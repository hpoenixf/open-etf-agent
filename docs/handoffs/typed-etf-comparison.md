# Strict TypeScript at the ETF comparison boundary

This maintenance change moves the existing ETF comparison and input parser to
`src/finance/etf-compare.mts`. The existing `src/finance/etf-compare.mjs` import
and the standalone `node src/etf-compare-cli.mjs` command keep their contracts.
Use `node dist/src/etf-compare-cli.mjs` in the built package.

The parser's output is untrusted; only snapshot validation admits input to the
calculation. The comparison explicitly distinguishes a comparable number,
missing observations, and present but incompatible evidence. An absent fee or
weight is not zero, and a return in a different currency, as-of date, or return
basis is not merged into a common comparison. The CLI keeps the same JSON,
formula/input provenance and input hashes in HTML, and the same error output.

The comparison remains an offline JSON/CSV operation. This change does not add
a market-data provider, use a database, or alter model, GUI, or portfolio policy.

## How to check

- `npm run typecheck` checks the strict production implementation and six
  rejected caller assertions through the retained import.
- `node --test test/etf-compare.test.mjs` exercises the actual CLI alongside the
  parser, calculations and report rendering; the tests cover missing data,
  incompatibility, zero, overflow, and malformed-input error precedence.
- To check an installed build, run `node dist/src/etf-compare-cli.mjs --left
dist/fixtures/etf-compare/alpha.json --right
dist/fixtures/etf-compare/beta.csv --start 2026-10-01 --end 2026-10-31`.
  Add `--format html` for a standalone report.

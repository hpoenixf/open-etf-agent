# Strict TypeScript for offline financial amounts

The existing financial-report CLI now computes numeric tokens, unit
normalization, explicit arithmetic adjustments and period comparisons in
`src/finance/report/financial-numbers.mts`. The metrics module still owns
disclosure/page selections, evidence validation and receipt construction. The
existing CLI and `parseFinancialNumber`, `financialUnits` and
`FINANCIAL_ARITHMETIC` exports remain intact.

Missing values, incomparable periods, and zero or negative growth baselines
retain their different meanings. A rejected conversion is not a scale: currency
and dimension still have to agree. The same numerical errors carry their original
code and message, and the reported arithmetic is still unrounded binary64.

Verify with `npm run typecheck` and
`node --test test/etf-compare.test.mjs test/financial-report-cli.test.mjs`.
The tests build synthetic reports through the CLI, then reopen, verify and
recompute them offline. This change does not acquire new PDFs or use any model,
financial-data provider, or database.

# Portfolio scenario CLI

Run a synthetic example without a server, model, or market feed:

```sh
npm run portfolio:scenario -- --example
```

The example's CNY 100,000 portfolio changes by **−10,100** under the first stated shock and **+5,030** under the second. These are hypothetical results, not forecasts. Local equity and gold shocks, currency changes, and the first-order effect of a parallel rate shift on bonds are supplied by the caller.

## Use a holdings export

For a CSV, map the four columns explicitly. This narrow interchange accepts UTF-8, LF or CRLF, unquoted fields and decimal CNY amounts with up to two fractional digits. Keep leading zeros in fund codes. The declared account total is supplied separately and must match the rows.

```csv
fundCode,bucket,navDate,marketValueCny
000001,synthetic-equity,2030-01-31,40000.00
000002,synthetic-gold,2030-01-30,20000.00
000003,synthetic-bond,2030-01-31,30000.00
000004,synthetic-cash,2030-01-31,10000.00
```

```sh
node src/portfolio-scenario-cli.mjs --csv-stdin --as-of 2030-01-31 --total-cny 100000 \
  --composition /private/compositions.json --factors /private/factors.json \
  --scenarios /private/scenarios.json --out /private/new-report < holdings.csv
```

The three JSON inputs use the `compositions`, `riskFactors`, and `scenarios` arrays shown in [the synthetic fixture](../fixtures/portfolio-scenarios.json). Existing `fund-valuation-statement@1` files are supported via `--statement /private/statement.json` instead of the CSV options. Named private inputs must be ordinary files owned by the caller, mode 0600; never commit real statements or reports. Without `--out`, JSON goes to stdout. With it, a **new** directory contains JSON, CSV, printable stand-alone HTML and a hash manifest.

The report preserves holdings, composition, factor and NAV dates; missing information is never renormalized into a whole-portfolio estimate. For example, if duration is absent for a 30% bond slice under a rate shock, only the other 70% can contribute, and the total portfolio impact is **null**. See the report methodology for FX cross terms, duration approximation, cent rounding and excluded costs. This command is local and read-only: it does not expose an HTTP route, read hosted accounts, fetch prices, send orders or write a ledger.

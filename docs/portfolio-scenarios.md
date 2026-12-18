# Portfolio scenario CLI

Use [a supported Node.js version and npm](../README.md#quickstart). In a fresh checkout, run the following command once from the repository root to install the locked dependencies. npm may need network access to download packages.

```sh
npm ci --ignore-scripts --no-audit --no-fund
```

After installation, run the synthetic example offline. It needs no build, server, model, or market feed.

```sh
node src/portfolio-scenario-cli.mjs --example
```

The example's CNY 100,000 portfolio changes by **−10,100** under the first stated shock and **+5,030** under the second. These are hypothetical results, not forecasts. Local equity and gold shocks, currency changes, and the first-order effect of a parallel rate shift on bonds are supplied by the caller.

## Export the synthetic example as HTML

From the repository root, choose an absolute output path that does not exist yet.
For example, on a Unix-like shell:

```sh
report_parent=$(mktemp -d)
node src/portfolio-scenario-cli.mjs --example --out "$report_parent/report"
```

Open `report.html` in the new `report` directory in your browser. The command prints a JSON receipt (including file names, sizes and SHA-256 hashes) to stdout; the directory also contains `report.json`, `report.csv` and `manifest.json`. If the destination already exists, the export refuses to overwrite it. Choose a different, unused destination rather than deleting an existing report. This example uses only the bundled synthetic fixture; no private holdings, market feed, model or database are needed.

## Verify a copied report

After exporting the synthetic example above, copy the bundle and check the copy:

```sh
cp -R "$report_parent/report" "$report_parent/copied-report"
node src/portfolio-ledger/verify-export-cli.mjs "$report_parent/copied-report"
```

The verifier prints a status for each of `report.json`, `report.csv`, and `report.html`. It exits with status 0 only if all three byte counts and SHA-256 hashes match `manifest.json`. A missing report, changed report, or invalid manifest gives a nonzero exit. The verifier only reads regular files inside the copied bundle. Linked files and manifests over 8 KiB are rejected. It does not rerun the scenario or contact a service. Matching the local receipt checks copy integrity, not who published the files.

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

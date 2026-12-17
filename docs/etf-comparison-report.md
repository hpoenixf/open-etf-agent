# Offline ETF comparison report

Use the validated ETF snapshot JSON/CSV input contract already used by the local comparison command. Generate a self-contained report from the public synthetic example:

```sh
node src/etf-compare-cli.mjs \
  --left fixtures/etf-compare/alpha.json --right fixtures/etf-compare/beta.csv \
  --start 2026-10-01 --end 2026-10-31 --format html > comparison.html
```

Open the saved HTML in a browser. It includes the comparison table, a signed return chart when returns are comparable, and the formulas and inputs that reproduce the results. The two SHA-256 digests identify the exact supplied input bytes; they do not attest to correctness or prove the inputs came from a public source. Nothing is fetched from the network. JSON remains the default and is unchanged. These files may contain labels and select observations derived from the input. Keep a report private if its input is private.

For PDF or web research, this command begins **after** facts have been extracted and assembled into the snapshot input contract. It does not automatically extract or cite PDF pages, or change the hosted conversation GUI.

## Saved public issuer pages

The [iShares acceptance case](../engineering/acceptance/ishares-etf-comparison/README.md) converts two saved issuer product pages to validated CSV and passes them to this CLI. It records source URLs, observation dates, page and CSV digests, and both output digests. Fees and sector weights have evidence; holdings and returns are explicitly missing. It does not automatically fetch pages in the browser workspace or normalize rounded weights. No Runtime, storage, scheduling, or provider behavior changed in this release candidate.

## Compare the two original issuer sheets cited in a Run

Use the public Research CLI to turn an ordinary completed Run into a separate, reproducible comparison. The two single-page inputs here are **synthetic**, not pending downloads or live fund data. Each `issuer-sheet@1` file is a compact JSON line in a UTF-8 text document. It pairs a normalized [ETF snapshot](etf-snapshot-comparison.md) with its declared HTTPS origin, UTC retrieval instant (`YYYY-MM-DDTHH:mm:ss.sssZ`) and a synthetic flag. Import only material you are allowed to use. The tool neither fetches nor authenticates the declared URLs. The cited page digest binds the imported text, not a remote site.

Run `node --test test/research-issuer-comparison.test.mjs` for the no-key exercise. For a live check, use a **separate** configured Research project with report capability. Only submit if you approve its provider, the selected public data and its cost limit. The worker can incur charges. Run once and inspect the result before considering any recovery.

```sh
node src/research-cli.mjs source import --project "$P" --files fixtures/etf-compare/issuer-pair.json
# Set M to manifestSha256 above and R to an unused Run ID.
node src/research-cli.mjs run submit --project "$P" --run "$R" --manifest "$M" \
  --question fixtures/etf-compare/issuer-question.txt --report-delivery artifact-required@1 \
  --approve-provider --approve-data --approve-cost
node src/research-cli.mjs run work --project "$P" --run "$R"
node src/research-cli.mjs run report --project "$P" --run "$R"
node src/research-cli.mjs report compare-etf --project "$P" --run "$R" \
  --start 2026-10-01 --as-of 2026-10-30
# Set D to the returned digest; read the same bytes and citation destinations in a new process.
node src/research-cli.mjs report read-etf --project "$P" --run "$R" --digest "$D"
```

The order is the saved report's source order. With ALPHA first and BETA second, the annual expense ratio difference is 20 − 35 = −15 bps. Matching holding A contributes 5,500 bps of overlap. The total-return index changes are 8% and 5%, a 3 percentage point difference. BETA has no sector breakdown, so its absence is explicit. With `--as-of 2026-10-31` both sheets are stale: the last observations retain their effective dates and no return is inferred for the missing endpoint. Data retrieved after the selected UTC day is rejected.

The extra report is a project-local, immutable JSON artifact in `issuer-comparisons/`. It never overwrites the Agent's prose or certifies its correctness. Its digest binds the project, Run, original report and revision, source coordinates, calculations and output text. Reopening verifies that exact document against the original saved pages, without rereading import paths, invoking the Agent or consulting the network. Use `run report` to inspect the original cited text. If either issuer sheet was omitted or the original is unavailable, the CLI does not find a replacement or launch another Run.

# Offline ETF comparison report

Use the validated ETF snapshot JSON/CSV input contract already used by the local comparison command. Generate a self-contained report from the public synthetic example:

```sh
node src/etf-compare-cli.mjs \
  --left fixtures/etf-compare/alpha.json --right fixtures/etf-compare/beta.csv \
  --start 2026-10-01 --end 2026-10-31 --format html > comparison.html
```

Open the saved HTML in a browser. It includes the comparison table, a signed return chart when returns are comparable, and the formulas and inputs that reproduce the results. The two SHA-256 digests identify the exact supplied input bytes; they do not attest to correctness or prove the inputs came from a public source. Nothing is fetched from the network. JSON remains the default and is unchanged. These files may contain labels and select observations derived from the input. Keep a report private if its input is private.

For PDF or web research, this command begins **after** facts have been extracted and assembled into the snapshot input contract. It does not automatically extract or cite PDF pages, or change the hosted conversation GUI.

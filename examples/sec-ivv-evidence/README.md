# Read one IVV prospectus disclosure with local MCP

This opt-in command uses the existing trusted MCP reader in a local process. It does not enable a tool in normal Fundlix sessions, call a model, use a key, or fetch any website.

## Try it from the repository root

Use the Node version and locked dependencies documented by Fundlix.

```sh
npm ci --ignore-scripts --no-audit --no-fund
node examples/sec-ivv-evidence/example.mjs
node --test examples/sec-ivv-evidence/example.test.mjs
```

With no arguments, **7 bp is made-up fixture data**. The result includes the MCP protocol receipt, an excerpt digest and an input digest.

## Inspect the selected filing (optional)

Check the [SEC filing index](https://www.sec.gov/Archives/edgar/data/1100663/000119312526327930/0001193125-26-327930-index.htm) for IVV, 497K and the July 31, 2026 filing date. Open its [primary HTML](https://www.sec.gov/Archives/edgar/data/1100663/000119312526327930/d113852d497k.htm), save that HTML locally (page source or HTML only, not PDF), and explicitly select the saved file:

```sh
node examples/sec-ivv-evidence/example.mjs --filing /path/to/d113852d497k.htm
```

The disclosed **total annual fund operating expenses** in this particular filing are **0.03% (3 bp)**. This is a percentage of the value of an investment, not a currency amount, trading cost, quote, NAV, or statement of today's fee. The example expects the identity and dated fee-table row; a missing, changed or ambiguous row yields an error rather than a number. Check the linked source yourself. A local file's hash binds what was read; it does not authenticate the file as SEC-served bytes. Inspect time and filing date are different.

[SEC reuse guidance](https://www.sec.gov/about/webmaster-frequently-asked-questions) permits reuse of public EDGAR filings. This example deliberately does not scrape or automate downloads. [SEC Fair Access](https://www.sec.gov/search-filings/edgar-search-assistance/accessing-edgar-data) applies to any future programmatic acquisition. Only one fixed filing is in scope; never point the example at private holdings or other sensitive data.

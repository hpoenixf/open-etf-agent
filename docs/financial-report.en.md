# Reproduce the financial report preview

[中文全流程](financial-report.md)

## Run the offline example

From the repository root, install the locked dependencies with `npm ci --ignore-scripts` on a supported Node 26 version. The demo then runs without a network connection or API key, using the repository's synthetic PDF filings.

```bash
DEMO_DIR="$(mktemp -d)/financial-report-demo"
node scripts/financial-report-demo.mjs "$DEMO_DIR"
node --import ./scripts/financial-report-offline-guard.mjs src/financial-report-cli.mjs verify --bundle "$DEMO_DIR/report"
```

Open `$DEMO_DIR/report/report.html` in a browser. The report includes comparison tables, a revenue chart and links to the relevant pages of the bundled source PDFs. The same folder contains Markdown, SVG charts and machine-readable evidence. These are synthetic examples, not investment data.

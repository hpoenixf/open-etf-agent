# Read one page of a scanned PDF

Use the research CLI when one physical page contains a scan and no native text or table. A request without `--send-image-page` never enables this path. Page numbers start at **1**. Choosing a page does not authorize another page or a replacement file.

**What leaves the host:** the question, the selected page as one PNG, its page number and hashes, and the normal tool conversation. No other PDF page or PDF bytes are uploaded. Only use a page the provider may process. The saved citation includes the original SHA-256, physical page number, PNG SHA-256 and an explicit warning: observations, including numbers, are **unverified visual inferences**. Check the original before relying on them.

This initial profile requires Linux with `/usr/bin/prlimit` and `/usr/bin/pdftoppm`, a single imported PDF (at most 1 MiB and 16 pages), and the direct Responses route below. The longest image edge is 1024 pixels. A PNG over 300 KiB, native text/table on the selected page, a changed source, or unavailable rendering stops the operation. There is no external OCR, automatic provider switch or background processing.

## Rehearse the exact selection offline

From a fresh checkout with the locked dependencies installed, create a project with a synthetic two-page scan. The second page is selected. These commands do not run inference.

```sh
set -eu
mkdir -p test-output
DEMO=$(mktemp -d test-output/selected-page.XXXXXXXX)
node --input-type=module -e 'import {writeFileSync} from "node:fs";import {scanFixture} from "./test/fixtures/selected-pdf-scan.mjs";writeFileSync(process.argv[1],scanFixture());' "$DEMO/pages.pdf"
printf '["%s/pages.pdf"]\n' "$DEMO" > "$DEMO/files.json"
printf '%s\n' 'Which two-digit number appears on the selected page? Cite [1]. If unreadable, say so.' > "$DEMO/question.txt"
cat > "$DEMO/config.json" <<'JSON'
{
  "schemaVersion": "research-project@1",
  "gateway": {
    "mode": "live",
    "provider": "openai-direct",
    "protocol": "responses",
    "endpoint": "https://api.openai.com/v1/responses",
    "model": "gpt-6.1-terra",
    "apiKeyEnv": "ETF_OPENAI_API_KEY",
    "maxOutputTokens": 1024
  },
  "capabilities": ["pdf", "report"],
  "limits": {"maxRounds": 3, "maxTools": 2, "model": 3, "tool": 2}
}
JSON
node src/research-cli.mjs project init --project "$DEMO/project" --config "$DEMO/config.json"
node src/research-cli.mjs source import --project "$DEMO/project" --files "$DEMO/files.json" > "$DEMO/import.json"
MANIFEST=$(node --input-type=module -e 'import fs from "node:fs";console.log(JSON.parse(fs.readFileSync(process.argv[1],"utf8")).manifestSha256)' "$DEMO/import.json")
```

Inspect the file and manifest before authorizing. The next command records explicit data, provider and cost approval; it renders locally and freezes the receipt, but **does not dispatch**. Stop here if you do not authorize that use.

```sh
node src/research-cli.mjs run submit --project "$DEMO/project" --run scan --question "$DEMO/question.txt" --manifest "$MANIFEST" --send-image-page 2 --approve-provider --approve-data --approve-cost
```

## Run and verify

Only the first command below spends money. Use an authorized credential already provided to the process through `ETF_OPENAI_API_KEY`. The CLI reads no dotenv file. A successful run takes three model calls: select the page, inspect the image and save a cited report, then summarize. If dispatch is uncertain, inspect the original run instead of creating another.

```sh
node src/research-cli.mjs run work --project "$DEMO/project" --run scan
node src/research-cli.mjs run inspect --project "$DEMO/project" --run scan
node src/research-cli.mjs run report --project "$DEMO/project" --run scan
```

Page 1 of this fixture says **17**, page 2 says **42**. Check the answer, the visual warning and both digests against the submitted receipt. Reopening the report verifies the original artifact without a new model call. A different document requires a new import and a new Run. Normal text-layer extraction and table tools still apply to PDFs submitted without the visual option.

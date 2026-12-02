# v1.0.21 candidate · webpage and PDF original reads

The CLI keeps readable material and its exact references when another original is incomplete, temporarily unavailable, or refused by the existing access rules.

## Run it

Use the existing owner research Project configuration and set `ownerConnectivity` to `{ "web": true, "linkedPdf": true, "evidenceReadOutcomes": true }`. `linkedPdf` remains optional. The Project must use the supported owner route. Supply the operator's existing API key through the Project's declared environment variable when working a Run.

```sh
node src/research-cli.mjs project init --project ./research-project --config ./project.json
node src/research-cli.mjs run submit --project ./research-project --run check-source --question ./question.txt \
  --approve-public-fetch --approve-provider --approve-data --approve-cost
node src/research-cli.mjs run work --project ./research-project --run check-source
node src/research-cli.mjs run report --project ./research-project --run check-source
```

For an existing Project, use `project update` with its current configuration hash. The setting is frozen at admission. Removing it restores the prior behavior for new Runs. Existing Runs retain their original configuration and receipt formats. Source-manifest submissions keep their existing CLI path and cannot combine it with `--approve-public-fetch`.

## Read and citation behavior

| Read status | Meaning |
| --- | --- |
| `verified` | The original returned readable static text under the current scope. |
| `partial` | The result covers a specific extract or physical page, or reports a page outside the retained PDF prefix. |
| `temporary-failure` | An acquisition failed temporarily. One further model-requested read is available for repeat-safe failures that have settled. |
| `rule-blocked` | Access, destination, or extraction rules prevented the read. Repeating an explicitly blocked source in the same Run is held locally. |

Linked PDFs still require a preceding consumed HTML link receipt. The read profile retains a bounded physical-page prefix after crossing the existing page or text budget when it already has readable material. PDF downloads, per-page bytes, parser resources and time limits are unchanged. Only excerpts that were actually returned can support an original citation. Direct GET timeouts with local close proof can be shown as temporary failures with the remote outcome unknown. Unknown acquisitions cannot be retried.

A settled DNS failure or interrupted response body can use the second acquisition slot. A subsequent successful PDF page read reuses that slot's retained bytes. HTTP timeout and server error responses report temporary unavailability without promising immediate retry. Unexpected dispatches without local-close proof still follow the existing unknown-outcome guard.

`run report` exposes `originalEvidence` on eligible Runs. Original citations are reopened against their local receipts. Plain URLs in the answer are listed as `link-only`, and incomplete or unmatched references affect evidence availability. The counts describe typed tool results, including locally held requests. The model sees plain-language failures. Owner acquisition inspection retains the machine diagnostics.

## Verification

```sh
TMPDIR=/private/tmp node --test --test-concurrency=1 \
  test/original-read-outcome.test.mjs test/pdf-input.test.mjs test/pdf-snapshot.test.mjs \
  test/web-linked-pdf.test.mjs test/web-acquisition-deadline.test.mjs test/web-acquisition.test.mjs \
  test/web-pdf-links.test.mjs test/research-project.test.mjs
```

On macOS the temp path resolves to a canonical directory. On other hosts, use a writable canonical temp directory. Fixed synthetic samples exercise CLI admission and resubmission, the durable Run, the original HTML and PDF readers, DNS and HTTPS failure handling, the isolated PDF parser, publication and cold readback. The report preserves committed answer bytes when citation receipts are later corrupted. Transport sockets and model responses are mocked. Live HTTPS receipt and model behavior remain unverified.

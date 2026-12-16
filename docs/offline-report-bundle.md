# Verify a published research report offline

Use an existing project and the Run ID of a report you can already open. Run from the checked-out repository with the supported Node version.

```sh
node src/report-bundle-cli.mjs export --project /path/to/project --run my-run --out ./portable-report
node src/report-bundle-cli.mjs verify --bundle ./portable-report
```

Open `report.md` in any text editor. `citations.json` maps original reference numbers to recorded public HTTPS URLs. A Web extraction chunk is the position within the saved static text. The physical page and section fields are null when the original record lacks those locations. Files imported locally, links with queries, and unverified sources are represented only in the omitted count. Source excerpts, file paths, runtime-generated source footers and operational IDs do not travel with the bundle. Authored report text is retained verbatim, so handle it within the original report's sharing scope.

Copy all three files. Keep the export's `manifestSha256` in a separate trusted note if you need to detect a replacement of the entire bundle.

```sh
node src/report-bundle-cli.mjs verify --bundle ./portable-report --expect-manifest YOUR_SAVED_SHA256
```

The offline check reads only the bundle. It checks integrity of the stored bytes and does not visit citations or assess the research. The destination must be a new directory. The manifest is written last, so an interrupted export without a manifest fails verification. Retry into a new directory.

Existing reports retain their storage and permissions. A Run with an unverifiable save record or without a committed publication cannot be exported. Reverting the candidate removes the CLI, and the original reports and created bundles remain readable as ordinary text and JSON.

For a reproducible example containing both public and local references, run `node --test test/report-bundle.test.mjs`. The example uses synthetic data, calls the real readback and CLI, and verifies a copy after removing the synthetic project.

## Recover an explicitly approved, exact result

The two commands above remain a shareable summary. Use `export-recovery` when you need the full original Markdown, verified source excerpts and qualifying attachments rather than a presentation copy. It selects one completed, published root Run and writes one new mode-0600 JSON file, never a Project or database backup.

```sh
node src/report-bundle-cli.mjs export-recovery --project ./origin --run RUN_ID \
  --review-body ORIGINAL_BODY_SHA256 --revision ORIGINAL_REVISION_ID --out ./result.recovery.json
node src/report-bundle-cli.mjs recover --bundle ./result.recovery.json \
  --expect-manifest SAVED_TRANSFER_SHA256 --revision ORIGINAL_REVISION_ID
```

Before export, a local operator with access to the original Project must review **the exact body, cited excerpts and registered attachments** and approve them for the receiving audience. `--review-body` is the SHA-256 of the original delivered text; `--revision` binds the exact report/evidence/attachment revision. Do not set either from a draft or an untrusted copy. This is explicit operator approval, not an automatic scan that can distinguish private words from public research. Do not export real holdings, nonpublic content or credentials. Protected results, selected private memory, unfinished Runs, unsigned picks of arbitrary attachments, unverified citations, and unsupported local source formats are refused rather than silently stripped. The public Web evidence slice requires bound original attachments and query-free HTTPS references. The repository's pinned synthetic PDF fixture is supported; ordinary local PDF uploads do not become public just by being attached. CSV and SVG must already be registered on the approved report revision. Files are returned as bytes, never rendered or executed by the recovery reader.

For a **completed Daily Brief published as an answer**, include `--conversation CONVERSATION_ID --message MESSAGE_ID` and verify the same root Run. Its original revision ID is `publication:ORIGINAL_BODY_SHA256`; the original body is the Conversation owner's saved canonical body, not the email's presentation. Existing verified public Web excerpts are included only if they resolve exact citations in that body. This slice refuses unverified/missing citations and Daily linked-PDF citations, and never regenerates a report to fill gaps.

Keep the export's `manifestSha256` separately in a trusted channel alongside the original revision ID. Both must match before any body or attachment bytes are returned. In a fresh directory, `recover` outputs the original body, proof-bearing citations, revision and attachment index as JSON. To obtain the verified inert attachment bytes, add `--artifact ARTIFACT_ID`; the result contains their base64 representation. A hash provided alongside an untrusted file is not independent authentication and these digests do not encrypt the file. Only give the bundle and separately conveyed digest to the intended recipients, and protect the copied file with filesystem permissions.

Recovery ignores the target's session settings, never creates tasks or changes stored results, and does not start an Agent, use a model or tool, fetch a citation, open a database or send mail. Only the export side reads the existing Project through its normal PostgreSQL or local read contracts. No account, provider settings, Run journal, grants, schedule, deliveries or old ledgers are copied. A repeat read of the same bundle proof returns the same bytes and does not write to the destination.

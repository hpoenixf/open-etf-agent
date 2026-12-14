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

### Read the verified original body by revision

Keep the export receipt's `manifestSha256` and the original `manifest.json`'s two `reportVersion` values in a separate trusted note. Do not obtain these expectations from the copy you intend to check. You can then retrieve the verified **bytes of the authored portion** of that report as JSON without having its Project:

```sh
node src/report-bundle-cli.mjs read --bundle ./portable-report \
  --expect-manifest YOUR_SAVED_SHA256 \
  --expect-revision revision:sha256:YOUR_SAVED_ARTIFACT_REVISION_HASH \
  --expect-publication YOUR_SAVED_PUBLICATION_REVISION
```

`read` returns the authored Markdown, its own SHA-256 and byte count, and the original public citation numbers and recorded locations. It reads from the same verified buffers, never reopens a member for display, and does not fetch those links, start a Run, execute tools, import accounts, or deliver mail. Treat the resulting Markdown and links as content, not commands. The trusted digest proves that the received bundle matches that digest, not who authored it; local file access remains the reader's authority.

The `offline-report-bundle@1` export intentionally omits the generated source appendix, documents and transport records. In particular, it does not contain original PDF bytes, CSV attachments or chart assets, and cannot validate or recover those items; the reader says `not-in-bundle-format`, not that no attachments existed. A completed Daily Brief without a separately saved report artifact is an original **Publication**, not a report revision. It remains readable via its authorized Workspace conversation using the original body revision and sources; it must not be exported by relabeling that Publication as a report artifact. Full artifact portability and Publication-bundle recovery are separate work, not database migrations.

Existing reports retain their storage and permissions. A Run with an unverifiable save record or without a committed publication cannot be exported. Reverting the candidate removes the CLI, and the original reports and created bundles remain readable as ordinary text and JSON.

For a reproducible example containing both public and local references, run `node --test test/report-bundle.test.mjs`. The example uses synthetic data, calls the real readback and CLI, and verifies a copy after removing the synthetic project.

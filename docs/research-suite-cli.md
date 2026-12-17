# Research templates and saved results

A research template saves a question format and its parameters, not a model, credential, schedule, or permission. Use it to repeat a method without copying an old conversation. The workbench searches the resulting project Runs, and stores labels separately from their original answers. Both commands run in a local project, not against a hosted account.

For an existing project (set `P` to its path), try:

```sh
npm run --silent research:template -- examples --project "$P"
npm run --silent research:template -- preview --project "$P" --id etf-comparison \
  --values fixtures/research-template-values.json > preview.json
```

Read the expanded `question` in the preview. The example values are synthetic. Previewing does not queue a Run. When ready, use the preview digest and a source manifest already imported into this project:

```sh
npm run --silent research:template -- submit --project "$P" --run comparison-01 \
  --preview preview.json --confirm-preview "$PREVIEW_SHA256" --manifest "$MANIFEST_SHA256"
npm run --silent research -- run work --project "$P" --run comparison-01
npm run --silent research:workbench -- list --project "$P" --query ETF
npm run --silent research:workbench -- read --project "$P" --run comparison-01
npm run --silent research:workbench -- organize --project "$P" --run comparison-01 \
  --revision 0 --patch '{"pinned":true,"tags":["review"]}'
```

The worker uses the project’s ordinary approvals; selecting a template does not grant them. A disabled template cannot admit a previously prepared preview. Editing a template creates a new revision and does not rewrite earlier Runs. Organizing a saved result requires its current label revision; stale revisions fail rather than overwriting someone else’s edit.

Search can match titles or the already-saved body. An interrupted Run with published sections can still be read. Use `--limit` and `--cursor` with the original filters to page through the same set of Runs, or `--archived all` to include archived items. These commands do not enable the hosted GUI, an editable PNG/HTML export, or a live provider. For a no-key end-to-end example run `node --test test/research-suite-cli.test.mjs`.

## Pin the issuer-evidence method for one Run

Use a local, report-capable project without Child execution. Import the [two synthetic issuer sheets](etf-comparison-report.md#compare-the-two-original-issuer-sheets-cited-in-a-run) into it first. Set `M` to the returned `manifestSha256`. Create the method once, then preview its question and current revision:

```sh
node src/research-suite/template-cli.mjs create --project "$P" --id issuer \
  --file fixtures/etf-compare/issuer-method.json
node src/research-suite/template-cli.mjs preview --project "$P" --id issuer \
  --values fixtures/etf-compare/issuer-method-input.json > issuer-preview.json
```

Read `issuer-preview.json`. Check the question, project, method ID, revision and template digest. Set `S` to that preview's `sha256` only if you want this rubric. For a new Run in a fixture project:

```sh
node src/research-suite/template-cli.mjs submit --project "$P" --run issuer-method \
  --manifest "$M" --preview issuer-preview.json --confirm-preview "$S" --as-method
node src/research-cli.mjs run inspect --project "$P" --run issuer-method
```

The `researchMethod` field records the revision and both digests. The main Agent gets the confirmed question in its normal Run. It receives no additional tools, child, data, or spending authority. A live project still requires independent provider, data and cost approvals. No automatic method selection occurs. An edit, disable or removal stops the old preview from admitting a **new** Run, even when the edited question is identical. Reopening or resubmitting the same accepted Run uses its original question and binding, not the latest template.

For an offline control, run `node --test test/research-method-selection.test.mjs`. It sends the same question and two documents with and without the rubric. Both scripted paths take two reads, one save and a final turn; choosing the method costs no gateway call. The test prints elapsed time, call count and page coverage. The extra prompt asks for common fee units, endpoint checks and explicit gaps. The fixture saves the same minimal text in both arms: it cannot establish that a model follows those instructions. For a live comparison, use two separately approved Run IDs under the same model and limits, then compare the **original reports** for correct numbers, dates, missing sectors and citation targets. The deterministic projection is a cross-check, not evidence of better model reasoning.

## Read-only saved research in the account Workspace

An authenticated Owner with an existing PostgreSQL Workspace can open **研究成果** to find completed saved reports by title. Each stable link belongs to the original Project and report revision, and can be reopened after signing in to that same Workspace. The viewer reads the original report body and the verified source excerpts, including physical pages when available. A missing or inconsistent original is shown as unavailable; opening it never searches again, starts the Agent, rewrites the report, or sends anything.

The browser checks at most 28 candidate Run records per page and never scans report bodies for list filtering. The project may contain up to 2,048 task directory entries in this bounded view. A page without matches can still have a next page. Cursors carry only the authenticated scope, filter identity, and a metadata position; the server does not store cursor files or another report copy. Editing, exporting, template reuse, and using a result in a new model run are not part of this view.

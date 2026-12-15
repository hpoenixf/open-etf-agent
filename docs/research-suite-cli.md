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

## Read-only saved research in the account Workspace

An authenticated Owner with an existing PostgreSQL Workspace can open **研究成果** to find completed saved reports by title. Each stable link belongs to the original Project and report revision, and can be reopened after signing in to that same Workspace. The viewer reads the original report body and the verified source excerpts, including physical pages when available. A missing or inconsistent original is shown as unavailable; opening it never searches again, starts the Agent, rewrites the report, or sends anything.

The browser checks at most 28 candidate Run records per page and never scans report bodies for list filtering. The project may contain up to 2,048 task directory entries in this bounded view. A page without matches can still have a next page. Cursors carry only the authenticated scope, filter identity, and a metadata position; the server does not store cursor files or another report copy. Editing, exporting, template reuse, and using a result in a new model run are not part of this view.

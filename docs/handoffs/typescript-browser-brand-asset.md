# First Workspace browser TypeScript pilot

Edit [brand-mark.mts](../../src/gui/brand-mark.mts) and run
`node scripts/browser-brand-mark.mjs --write` to refresh the checked-in browser
asset. The build rejects stale output and validates the normal JavaScript syntax.
The generator uses the existing lockfile-pinned development compiler, not a
bundler or Node's unstable raw type-stripping output.

Both the source Workspace and the clean release archive serve the same
`/brand-mark.mjs` JavaScript URL and exports. The archive needs no compiler and
does not contain the authoring file. The browser does not request or parse a
`.mts` module. Vendor Marked is unchanged.

The Workspace serves eight first-party browser modules: `gui`,
`schedule-management-page`, `owner-memory`, `markdown`,
`public-pdf-navigation`, `answer-image`, `brand-mark`, `financial-chart-view`.
Only `brand-mark` is authored in TypeScript in this pilot; the seven others
remain hand-authored JavaScript. The separate guest and account scripts are not
Workspace modules and are unchanged.

Optional real browser check (existing Chromium/Puppeteer support only):
`node scripts/ci/browser-brand-mark-smoke.mjs [clean-extracted-release-directory]`.
Use the existing `GUI_OWNER_PREVIEW_CHROMIUM` and
`GUI_OWNER_PREVIEW_PUPPETEER` environment variables. It opens the offline Workspace,
submits a fixture conversation, clicks Export Image and verifies the actual PNG
download contains the expected brand pixels on both surfaces.

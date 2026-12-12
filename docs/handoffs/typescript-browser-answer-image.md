# Workspace image exports in TypeScript

Edit [answer-image.mts](../../src/gui/answer-image.mts) or
[brand-mark.mts](../../src/gui/brand-mark.mts), then run
`node scripts/browser-assets.mjs --write`. The checked-in JavaScript assets let
source users launch the Workspace without a prior build. The existing
lockfile-pinned development compiler renders only these two files; there is
no bundler or runtime compiler. The build rejects generated drift and
validates normal JavaScript syntax. The repository's strict typecheck covers
the authoring files and checks the DOM block and Canvas paint contracts.

Both the source Workspace and the clean release archive serve the historical
`/answer-image.mjs` and `/brand-mark.mjs` URLs and exports. They continue to
serve JavaScript with `nosniff`. The browser never requests the authoring
files, and the archive contains neither authoring file nor the compiler.
The existing trusted-figure filter, text and graph order, local downloads,
and canvas budget keep their prior behavior.

Two of eight first-party Workspace browser modules have a TypeScript source.
The remaining six are `gui`, `schedule-management-page`, `owner-memory`,
`markdown`, `public-pdf-navigation`, and `financial-chart-view`. Vendor
Marked and the separate guest/account pages are not part of this migration.

Optional Chromium parity check:
`node scripts/ci/browser-answer-image-smoke.mjs [clean-extracted-release-directory] [stable-checkout]`.
Set the existing `GUI_OWNER_PREVIEW_CHROMIUM` and
`GUI_OWNER_PREVIEW_PUPPETEER` environment variables. It uses a loopback
Workspace and no model calls. It checks the real UI export, then paints a
separate synthetic chart fixture with a trusted and an unrelated figure.
The PNGs must match the stable checkout and clean archive byte-for-byte when
they are supplied, using the same browser and fonts.

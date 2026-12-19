# Fundlix product site

This directory owns the bilingual product introduction, trial and operator paths. Technical learning and implementation articles stay on the separate engineering site; the Reading page only curates links and short original summaries.

- English: production path /fundlix/
- 简体中文: production path /fundlix/zh-CN/
- Both languages: home, product, trial, Data, Eval, Suite, roadmap and selected reading.
- Data: /fundlix/data/ and /fundlix/zh-CN/data/. Pin the public Data and Eval commands to versions verified in clean registry installations. The home and product pages link all four projects under #ecosystem.
- Eval: /fundlix/eval/ and /fundlix/zh-CN/eval/. Suite: /fundlix/suite/ and /fundlix/zh-CN/suite/, with a developer entry under product/#developer-suite.

## Edit, check and preview

    node docs-site/build.mjs
    node docs-site/check.mjs
    python3 -m http.server 8080 --bind 127.0.0.1 --directory docs-site/public

Open http://127.0.0.1:8080/. The pages use relative links that also work below the production mount. The automated check verifies the nested path and all exact generated outputs. No new package is needed.

To preview the production mount locally, run these commands from the repository root instead:

    node docs-site/build.mjs
    preview_dir="$(mktemp -d)"
    mkdir "$preview_dir/fundlix"
    cp -R docs-site/public/. "$preview_dir/fundlix/"
    python3 -m http.server 8080 --bind 127.0.0.1 --directory "$preview_dir"

If the quick-preview server is running, stop it first to free port 8080. Open
http://127.0.0.1:8080/fundlix/ and http://127.0.0.1:8080/fundlix/zh-CN/. From the
English home page, switch to 简体中文, then open the product tab and confirm it
stays under /fundlix/zh-CN/. Stop the server with Ctrl+C when done; the temporary
directory can then be removed. Canonical URLs and the sitemap still identify the
production site. This recipe serves a local copy only; it does not publish anything.

Change localized copy in content.mjs and shared layout/SEO in build.mjs, regenerate the public HTML and sitemap, then submit both sources and the outputs in the same pull request. Keep the roadmap and pilot claims distinct from release-backed product functionality. Link to the repository's current Node.js requirements rather than maintaining a second copy. Existing home section anchors remain stable.

## Publishing contract

Fundlix owns the source. The existing canonical host checks out a reviewed Fundlix commit and verifies the explicit public file allowlist and SHA-256 values before copying to /fundlix/. The authoring files never ship in the public directory. Do not publish a competing site or change DNS to ship docs. Product docs publication does not deploy the application.

This tree has 22 public files, including four new Eval and Suite pages. When publishing this revision, the host must recognize both new routes in each language in its explicit allowlist and verify them on the canonical domain. Do not change the host pin before the Fundlix source is merged and reviewed. The Suite link is a local demo, not an npm registry release or application deployment.

The mascot and logo under public/assets are exact byte copies of the approved files from docs/assets/brand. Match the approved files after brand changes, and update the host's pinned asset hashes deliberately. Open Graph uses the existing 1254×1254 mascot PNG. Search metadata and sitemap point to hpoenixf.com; any robots.txt belongs at the host root, not in this mount.

The two home pages link to localized `overview.txt` files generated from the same public copy. They are useful for readers and tools that cannot render HTML. The HTML pages remain canonical; the text files are not a separate indexing program. Delivery must retain a `text/plain` response on the canonical host.

Layout references: [Actual Budget](https://actualbudget.org/) separates product explanation, a trial and manual setup. [OpenBB](https://docs.openbb.co/) routes readers by what they want to do. The site uses these ideas without copying their content, visual assets or feature claims.

### IVV disclosure example

The Try page and both READMEs link to one frozen SEC excerpt. Source and excerpt metadata live in ivv-disclosure.mjs; this was transcribed from the linked public filing. The excerpt SHA-256 covers only the normalized English lines, not the SEC HTML. It is independent of the CLI's default synthetic 7 bp demo and does not claim a live Agent result.

    node --test docs-site/ivv-disclosure.test.mjs
    node docs-site/build.mjs
    node docs-site/check.mjs

For manual checking at the production mount, open both localized Try pages on narrow and wide screens. Tab to the fee link, press Enter, and confirm the highlighted row says Total Annual Fund Operating Expenses, not Management Fee. Reload that URL and confirm the same row. Open the SEC link to check the disclosure date and both lines. When a real first-use study is run, use five new visitors and note how many independently locate the amount, date and evidence within 30 seconds. Do not count this as passed until observed.

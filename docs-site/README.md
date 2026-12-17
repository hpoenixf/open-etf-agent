# Fundlix product docs

This folder owns the standalone product manual, separate from the Agent engineering article library. Mount only public/ at the existing canonical site's /fundlix/ through its Pages build. The Chinese entry is /fundlix/zh-CN/. Do not publish a competing copy on another Pages hostname.

## Preview and verify

From the repository root:

    node docs-site/check.mjs
    python3 -m http.server 8080 --bind 127.0.0.1 --directory docs-site/public

Open http://127.0.0.1:8080/. Both language pages use relative links and assets so the same files work under the nested production mount. No dependency installation, API key, database or login is needed to preview the documentation.

## Ownership and publishing

- Fundlix owns the product content. Change both languages together in the same PR and keep prerequisites aligned with the authoritative repository guides. Keep introductory product and trial guidance here; put engineering tutorials, experiments and background in the separate technical article site.
- The host repository owns only the mount and verification. In its build, copy the exact docs files from a reviewed, immutable Fundlix commit. Do not add a second copy of the sources or deploy from a mutable branch reference.
- Before linking the documentation from product READMEs, verify both production URLs, the stylesheet, language switch, anchors and mobile layout. Verify that the published files are the same bytes as the selected commit. Publishing these docs does not deploy or upgrade Fundlix.
- Add new product guides only for released paths with actual evidence. Refer to the current Node.js quickstart rather than creating a second compatibility range.

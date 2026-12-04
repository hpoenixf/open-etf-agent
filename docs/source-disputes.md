# C — Verifiable multi-source disagreement (WIP)

This is a **cross-source comparison**, not the arithmetic checker or an announcement watcher. The caller supplies facts already extracted with original PDF/web citations and normalized numeric values. Each claim records document identity and SHA256, literal excerpt with its own SHA256, physical `page` and `line`, original report period, consolidated/segment/share-class scope, method and unit.

```sh
node src/source-disputes-cli.mjs compare --input /path/to/synthetic-pair.json --store /tmp/disputes
node src/source-disputes-cli.mjs inspect --store /tmp/disputes --sha COMPARISON_SHA256
node --test test/source-disputes.test.mjs
```

`compareSourceClaims({left,right,resolveOriginal})` optionally accepts the **existing original reader's** proof callback, which must return the exact excerpt at the named locator. Without that callback the result visibly says `verifiedOriginals:[false,false]`. Different subject, period or financial scope is never elevated into a conflict. Incompatible same-basis claims remain `unresolved`, including primary vs secondary disagreement. Explicit supersession picks the newer source only when **both original excerpts and an independently verified revision chain** are proven by the existing source registry's `resolveSupersession` callback. A model-authored `supersedes` field alone can never adopt a claim. The immutable report preserves both claims, exact snippets, document hashes, page/line and adopted/rejected rationale.

No live scraping, unauthorized private data or automatic model selection. The CLI can inspect/record claimed excerpts but cannot independently verify remote originals; integrate the original-source resolver before treating a supersession as adopted evidence.

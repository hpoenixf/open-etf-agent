# Explicit public Web sources (development)

This module adds a finite, operator-selected HTTPS acquisition to an existing research project. It is not a search agent or a browser. These development instructions do not claim public-network or model qualification.

```sh
node src/research-cli.mjs source acquire --project ./research-project \
  --acquisition selected-web-01 --urls ./selected-urls.json --approve-public-fetch
node src/research-cli.mjs source acquisition --project ./research-project \
  --acquisition selected-web-01
```

`selected-urls.json` is a JSON array of exact public HTTPS page URLs. Use `--redirects` with a second JSON array to admit exact redirect destinations, and `--base-manifest` to append to one explicitly selected immutable source manifest. An omitted base means no base, not “whichever manifest is latest.” Acquisition does not select a manifest for later tasks automatically: submit the returned manifest hash explicitly using the ordinary research task interface.

## One owner, no automatic replay

The project claims the acquisition ID before any network request, then persists its immutable plan. A concurrent attempt with the same ID cannot fetch. Success records the exact resulting manifest; failure or interruption does not grant retry permission. Inspection is read-only, never resumes a request, and validates terminal counters against successful source receipts. A claimed ID without a complete terminal is unknown, not evidence that no request occurred. Use a new operation only after reviewing the old outcome and obtaining appropriate authority; a new ID is not permission to bypass a denial or rate limit.

## Bounded and fail-closed

- At most 4 selected pages, 16 total HTTP requests, and 3 redirects per page. Redirect destinations must already be admitted. HTTPS only; no credentials, IP-literal host, non-default port, or fragment.
- Every resolved address must be public unicast. The accepted address is pinned to the actual HTTPS request while the original hostname remains the TLS/SNI/Host identity. The default route adds no proxy, alternate resolver, or authentication fallback; the separately selected development profile below has its own explicit contract.
- Robots rules are checked before each origin's page. A missing robots file (404/410) is allowed; access denial, rate limiting, unsupported responses, malformed/oversized rules, and a positive crawl delay fail closed. The deliberately limited robots profile does not promise unrestricted RFC compatibility.
- UTF-8 HTML or text only. No JavaScript, nested-resource fetch, login, remote PDF, or visual inspection. HTML uses pinned parse5 with parsing-time structure/work guards and text extraction limits.
- Each original page and the combined Web originals in a selected catalog are capped at 2 MiB. Extracted text remains capped at 256 KiB per page acquisition and 512 KiB per catalog; robots responses remain capped at 64 KiB each. Each page acquisition also bounds accepted bodies, including robots, to 2.5 MiB; the whole operation also has the request/page bounds above. A received chunk crossing a limit is rejected, not stored as a valid source.
- The operation has a cooperative 30-second deadline and aborts owned HTTP requests. OS DNS callbacks can arrive later but cannot cause dispatch after cancellation. Synchronous parsing is structurally bounded, not a hard CPU-preemptive sandbox; no all-descendant or remote-settlement guarantee is implied.

## Evidence stays attached

The source identity includes the acquisition and project, exact admitted base, requested/final URL, retrieval time, original-byte hash and size, extraction profile, and page-map hashes. Equal body bytes fetched from distinct occurrences do not silently become the same source. HTTP redirects and robots observations are archived separately and hash-bound to that receipt.

The ordinary Source → tool result → Result → Report → Artifact → cold Reader path retains this Web provenance. Originals are inert attachment downloads, with `nosniff` and a restrictive content policy, rather than active HTML rendered by Reader. A report containing real Web evidence is not labelled synthetic. Cold reads validate persisted bytes and do not refetch or reparse the public page.

This is an evidence transport contract. It does not guarantee the model's factual reasoning, citation choice, or research completeness. Those observations must be reported independently of Runtime contract results.

## Compare retained claims and verified publisher corrections

```sh
npm run research -- source compare --project ./research-project --selection ./compare.json
```

Choose two previously acquired `text/plain` UTF-8 originals in this Project. Each selector names the acquisition ID, its original requested URL and a 1-based physical line in the retained original bytes. An optional `notice` uses the same selector with line 1. No other input can select a preferred result or assert authority.

```json
{
  "left": {"acquisitionId":"release-original","url":"https://publisher.example/original","line":2},
  "right": {"acquisitionId":"release-corrected","url":"https://publisher.example/corrected","line":2}
}
```

A supported claim is one compact JSON record on one line, exactly as published, not an operator's or model's transcription. For example:

```json
{"schemaVersion":"open-etf-source-claim@1","subject":"fund-a","field":"net-assets","period":"2026-Q1","basis":"end-of-period","market":"XNAS","asOf":"2026-03-31T20:00:00.000Z","currency":"USD","unit":"million","value":"9007199254740992.00000000000000000001"}
```

Subject, field, period, measurement basis, market, UTC observation timestamp, currency and unit must all agree. Periods use `YYYY`, `YYYY-Qn`, or `YYYY-MM-DD/YYYY-MM-DD`; currencies use three uppercase letters or `none`. Retrieval time does not replace the observation time. Values are compared as exact decimal strings (up to 64 digits on either side of the separator, without exponents or rounding; trailing fractional zeroes do not differ). No currency, unit, period or timezone inference is performed. The result gives both source IDs, original and retained-page digests, and original line and line digest when verified. Different scopes are `incomparable`, equal values are `equal`, and competing values without usable proof are `unresolved`. Missing, failed, unknown, corrupt and unsupported evidence is distinguished. An unsupported document is not turned into an inferred claim.

**Opt-in publisher proof.** Only the local operator may provision one issuer's independently authenticated existing Ed25519 public key and exact HTTPS origin in the process setting `OPEN_ETF_SOURCE_REVISION_AUTHORITY` (JSON with exactly `issuer`, `origin`, `publicKeySpki`; the origin has no trailing slash and the key is unpadded base64url DER SPKI). Verify the key and origin outside the compared documents before provisioning. Do not generate a key to sign a publisher's statements yourself. No key is configured by default; keys read from a notice, comparison input, retrieved content or model output are never trusted.

The supported publisher notice is a retained UTF-8 plain-text document, at most 8 KiB, with exactly two LF-terminated lines:

1. Compact JSON with `schemaVersion: "open-etf-source-correction@1"`, the pinned `issuer`, and `scope` containing exactly the eight comparison fields above (without `value`). It also has `previous` and `replacement`, each containing exactly `url`, `sha256` (raw original digest) and `line` (original 1-based line).
2. Unpadded base64url Ed25519 signature by that publisher for the UTF-8 bytes `open-etf-source-correction@1\n` followed by the exact first line without its terminating LF.

All three originals must come from separate single-page successful acquisitions on the pinned origin, each with exactly one document response and one robots response (no redirects); both signed original references and the complete scope must match. A verified signature and matching edge can mark the replacement as `officially-corrected`, with the verified notice reference and key fingerprint. It does not modify either original or prove that the selected notice is latest. HTTPS, a reprint, two versions at one URL, an unsigned statement, or `supersedes` in a model response are not revision proofs. This first slice does not interpret ordinary HTML, PDF, unsigned filings or arbitrary publisher notice formats.

Comparison reads existing evidence only. It does not acquire sources, run a model, create a Run/report or rewrite any receipt. Repeat with the same retained inputs and authority setting to read back the same result.

## Explicit platform profile (development increment)

The default `system-direct@1` route and its existing records are unchanged. An operator can prospectively select `--network-profile platform-doh-pinned@1`. It is never selected automatically after a failure. This separate profile is implemented and under offline verification, not yet qualified by a public acquisition.

It snapshots the existing environment proxy configuration before claiming the acquisition. It adds no proxy service, credentials, global dispatcher or trust setting. Missing/invalid configuration or a conflicting/unsupported `NO_PROXY` rule fails rather than choosing a direct route. The currently qualified native proxy API target is Node 26.11.1; other runtimes are refused for this opt-in profile.

The fixed resolver is Cloudflare DoH (`cloudflare-dns.com`, bootstrap `1.1.1.1`), through a pinned CONNECT destination with the original TLS/SNI/Host identity. Both A and AAAA must return bounded, non-truncated, identity-matching NOERROR replies. A single-family NODATA is permitted, but two empty families, CNAME/unsupported records, malformed replies or any unsafe address refuse the acquisition. “Complete answer set” means both families returned for this operation, not every address a DNS zone might ever return.

DNS, robots and page requests share the 16-request operation cap and 30-second deadline. Plan@2 adds a 1 MiB accepted-response-body cap across the operation, retaining the old original/text and per-body limits. DNS bodies are bounded, retained with their hashes, and reparsed during cold inspection. Proxy connection attempts are separately observed, not substituted for HTTP responses. Old plan/transport/terminal @1 remain readable; new @2 records name the selected profile. The original `web-source@1` identity stays unchanged because its admission and transport hashes already bind those records.

Access denials, rate limits and unknown effects still stop without fallback. No success on a proxy-backed path qualifies the older direct path, and historical examples of successful page acquisition are not evidence for this implementation.

### Existing exclusion selectors

The bounded `NO_PROXY` parser preserves exclusion intent even where the native proxy API ignores CIDR syntax. A matching host, address or strictly parsed CIDR refuses this profile; a valid nonmatching CIDR does not remove or rewrite the configuration. Complete bare IPv6 addresses are parsed before optional hostname-port rules. Malformed, mapped-family or unsupported/ambiguous selectors fail closed. This is compatibility with existing policy, not permission to route around an exclusion.

### JSON-budgeted logical text pages

New acquisitions use `utf8-text-json-pages@3` or `static-html-parse5@8.1.0-json-pages@3`. These are logical text pages, not physical/visual pages. Each page preserves complete Unicode codepoints and is bounded to 131,072 raw UTF-8 bytes, first JSON-string content bytes, and second JSON-string content bytes (excluding their fixed delimiters). At most 16 pages are allowed; an overflow fails with `WEB_PAGE_LIMIT`, never truncates. Concatenating pages exactly restores the extracted text. Original HTML/text bytes remain unchanged.

Legacy `utf8-text@1`/HTML v1 profiles retain their original 64,000 raw-byte pages; JSON-pages `@2` retains all three 65,536-byte limits. Cold reads preserve those identities and never repaginate. The 262,144-byte per-body/text and 524,288-byte source-set limits are unchanged; the 16-page ceiling does not expand them. The new text budget is not a whole-request guarantee: provenance, questions, history, and tool-call metadata still consume context. New Projects default to a configurable, frozen 1MiB context budget; old tasks without that field retain their historical limits. Runtime and Gateway encoding guards can still refuse oversized input.

# Daily Watch official publisher hints (#333), first slice

## Scope

Use a fixed, bounded publisher snapshot supplied by a trusted worker launcher for a labeled Owner Daily Watch with existing public-web connectivity. Accept only official Federal Reserve releases/speeches/testimony and SEC EDGAR filing URLs with explicit, valid publication times. Feed selection and transport, operator contact policy, issuer onboarding and the independent backup-provider lane are separate. No new request, model call, Watch setting, permissions, retry, dispatch, scheduler or email behavior is added here.

## Evidence

Select at most three relevant candidates from a maximum of twelve normalized public records. Use existing immutable report-window bounds; a delayed worker does not widen the cutoff. SEC accession duplicates and Federal Reserve canonical URL duplicates are one item. Conflicting same-original summaries are ineligible. Preserve each official URL, publisher, publication timestamp and distinct retrieval timestamp. Candidate text is untrusted publisher-summary data. A single clearly dated, attributable summary can support a basic qualitative item; exact/disputed claims require an opened original or are omitted. Do not mint full-source markers for excerpts, pad coverage, include diagnostics in the report, or treat an absent item as evidence of no news.

## Tests and rollout

Tests exercise the actual Daily Watch prompt entry point, legacy and expanded bounds, out-of-window or malformed dates, duplicates, URL admission, overview-only qualification and the no-evidence baseline. The host startup option defaults to unset and applies only to already enabled public-web brief mode, excluding isolated paid trials. No actual feed was fetched. A later acquisition adapter must follow the [Federal Reserve feed guide](https://www.federalreserve.gov/feeds/feeds.htm) and [SEC Fair Access](https://www.sec.gov/search-filings/edgar-search-assistance/accessing-edgar-data) with the operator's declared contact identity and rate policy; do not pass current generic web UA to SEC as an approved connector. Retain independently obtained originals under their own policy and production acceptance separately.

## Opt-in Fed snapshot operator exercise

The optional Python standard-library helper defaults to [Fed monetary-policy RSS](https://www.federalreserve.gov/feeds/press_monetary.xml). Select [Fed speeches RSS](https://www.federalreserve.gov/feeds/speeches.xml) explicitly with `--channel speeches`; each invocation reads just one feed and neither covers all Federal Reserve or US market news. Install no libraries and supply no credentials. It makes one fixed-URL request, without following redirects or retrying. An operator-saved RSS file can be normalized offline instead; provide its true recorded UTC acquisition time, not today's time or a filing's publication timestamp.

```sh
# Only on a machine allowed to read the public Fed feed.
python3 scripts/daily-official-fed-snapshot.py --fetch > fed-snapshot.json
# Alternatively capture speeches, not a merged snapshot.
python3 scripts/daily-official-fed-snapshot.py --fetch --channel speeches > fed-speeches.json
# Offline alternative; use the exact timestamp of the original acquisition.
python3 scripts/daily-official-fed-snapshot.py --xml /path/to/press_monetary.xml --retrieved-at 2026-12-16T22:45:00Z > fed-snapshot.json
python3 scripts/daily-official-fed-snapshot.test.py
```

A successful output can be explicitly bound to the dedicated scheduled-worker launch as `ETF_GUI_DAILY_FED_SNAPSHOT` (local absolute path). The Web role, arbitrary Watch JSON, public endpoints, default offline examples and restricted paid trials cannot activate this handoff. The Worker checks the normal labeled brief and public-web gates, reads the bounded file once on launch, accepts only Fed hints from this file, and still qualifies them with each Watch's frozen cutoff. Keep acquisition and activation separate; a failing capture must not replace an existing verified local file. There is no automatic refresh or production deployment here, and no automatic SEC or issuer acquisition. Normalize a source once only where its terms permit retaining excerpts.

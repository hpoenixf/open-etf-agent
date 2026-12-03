# Retained financial claim verification

Candidate 1.0.37 adds an independent, read-only check of explicitly declared financial numbers against already saved PDF cells. It uses the existing `project-sources` manifest reader and native PDF table evidence. It does not download a report, rerun an Agent, parse an original PDF again, or change a delivered answer.

The supported operations are year-over-year growth (`yoy`), quarter-over-quarter growth (`qoq`), a declared profit/revenue margin (`margin`), a reported amount (`value`), unit conversion (`convert`), and individual chart points (`chart`). Exact decimal arithmetic uses bounded integers and rational division. The host chooses display precision; a claim cannot supply its own tolerance, rounding policy, or executable formula.

## CLI

Use Node 26.8.1 or later within the repository's declared 26.x engine range. The candidate intentionally adds no package/runtime dependency or shared CLI change.

```sh
node src/financial-verify-cli.mjs cells --project /absolute/project --manifest MANIFEST_SHA
node src/financial-verify-cli.mjs verify --project /absolute/project --manifest MANIFEST_SHA --claims /absolute/claims.json
```

`cells` returns a stable inventory of retained cells, values, exact row/header/unit, physical page number, page hash, original PDF hash, and snapshot hash. It accepts `--page`, `--limit` (1–128), and an exact `--after` reference returned as `next`. No new record insertion is possible inside a content-addressed source manifest.

`verify` accepts `--decimal-places` (0–8, default 2). Exact rational equality passes at its original precision; an explicitly host-rounded representation also passes. Displayed expected values use half-away-from-zero rounding, and `arithmetic.comparison` distinguishes `exact`, `host-rounded`, and `mismatch`. A successful command exits 0 even when individual claims mismatch or remain unverified; inspect `counts` and `results`. Input/store failures exit 1 with a bounded error code. Provider bodies, stack traces and paths from exceptions are not printed.

### Runnable synthetic example

```sh
node scripts/verify-financial-claims-demo.mjs
```

This creates an isolated synthetic PDF, imports it with the existing importer, writes a claims file, and produces `verification.json`. Its output includes command argument arrays with the exact generated paths and manifest SHA. The same report yields:

| Case | Result |
| --- | --- |
| Q2 revenue YoY 20% | verified |
| Q2 revenue QoQ 9.09% | verified |
| Q2 net margin 20% | verified |
| USD 120 million conversion | verified |
| Three revenue chart points | verified, 3/3 points |
| USD 120 claimed without the million scale | mismatch; expected USD 120,000,000 |
| Q1 used as the preceding-year quarter | mismatch; exact period differs |
| Referenced physical page 2 absent | unverified; no expected number invented |

The demo requires the full checkout because it reuses the existing synthetic PDF fixture builder. The generated files stay in ignored `test-output/`. They are not real issuer data.

## Input contract

The claims file has exactly two fields: `schemaVersion: "financial-claims@1"` and `claims`. A source reference is copied from the retained inventory, for example `pdf:<original-sha256>:p1:t1:r1:c3`. It is never an arbitrary number or a filesystem path.

```json
{
  "schemaVersion": "financial-claims@1",
  "claims": [
    {
      "id": "revenue-yoy",
      "operation": "yoy",
      "metric": "Revenue",
      "period": "2026-Q2",
      "current": "pdf:<original-sha256>:p1:t1:r1:c3",
      "baseline": "pdf:<original-sha256>:p1:t1:r1:c1",
      "value": "20",
      "unit": "%"
    }
  ]
}
```

The example placeholders must be replaced by actual inventory references. `metric` must match the retained row label (case-insensitive, Unicode NFC). No fuzzy semantic match is claimed.

| Operation | Additional fields beyond `id`, `operation`, `metric`, `period`, `value`, `unit` |
| --- | --- |
| `yoy`, `qoq` | `current`, `baseline` cell references |
| `margin` | `numerator`, `denominator`, `denominatorMetric` |
| `value`, `convert` | `source` cell reference |
| `chart` | Has `id`, `operation`, `metric`, `unit`, `points`; each point has `period`, `source`, `value` |

Values are explicit decimal strings. Input is bounded to 64 claims, 32 points per chart, 128 distinct source reads, and 128 KiB. Duplicate top-level IDs fail the batch. A malformed individual claim becomes unverified while other valid claims remain readable.

## Period and unit rules

Periods keep quarters, whole years and cumulative durations separate: `YYYY-Q1` through `YYYY-Q4`, `YYYY-FY`, `YYYY-6M`, and `YYYY-9M`. The existing parser's explicit English headers such as `Three months ended 30 June 2026` are recognized as Q2; `Six months ended 30 June 2026` remains 6M. An isolated end date does not prove a quarter. Unknown header styles remain unverified. QoQ requires immediately adjacent quarters, including Q1 against the prior year's Q4. YoY requires the same period kind one year earlier.

Currency units support the explicit USD/EUR/GBP/CNY/RMB/JPY/HKD names and thousand/million/billion scales. RMB and CNY share the same currency dimension. Percent, ratio and basis-point conversion is supported when an existing typed source supplies that unit. No FX rate is inferred. Growth and margin need compatible currency operands and a percent output. Zero denominators and negative growth bases stay unverified; the candidate does not pick an accounting convention silently.

Two operands must come from the same original PDF. Cross-document entity/restatement reconciliation requires a separate explicit binding and is unverified in this version. The verifier never assumes that matching row names identify the same issuer.

## APIs and source authority

`verifyProjectFinancialClaims({projectDir, manifestSha256, claims, displayPlaces, signal})` reopens the existing immutable source reader on every invocation. A changed source object is rejected by the original manifest/hash checks. The module does not persist a second source store.

`verifyFinancialClaims({claims, resolveCell, displayPlaces, signal, sourceTimeoutMs})` is the host integration API. `resolveCell` is trusted host code that must enforce current source/run authorization and return a `retained-financial-cell@1` from retained evidence. Model-authored JSON and a hash alone are not source authority. Reads are cached only within one bounded verification call. A new call re-resolves all sources; revoked or unavailable evidence cannot reuse a prior success.

`linkedPdfFinancialResolver({resolveCell, callId})` adapts the existing linked-PDF owner's scoped resolver. It passes the exact PDF cell reference and current admitted call ID to the owner. The adapter preserves original source hash, physical page, cell metadata and URL. It does not invent page/snapshot hashes when the owner does not expose them. This is an API seam; automatic insertion of a new model tool is not part of this candidate.

## Results and limits of acceptance

Each scalar result has independent `source`, `metric`, `period`, `unit` and `value` checks (`match`, `mismatch`, `unknown`). The item status is `verified`, `mismatch`, or `unverified`. A known mismatch is retained even if another field is unknown. Expected numbers are emitted only when source, metric, period and unit agree. Missing evidence produces no expected number. Chart results retain a separate result and denominator for every point.

Source lineage includes original PDF hash, available snapshot/page hashes, cell text hash, original value/unit/header/row, physical page and cell coordinates. `verificationSha256` covers the report body, including source scope for the Project API. It is an integrity identifier, not a source-access grant.

`publication: "unchanged"` and `blocking: false` are explicit: a failed or incomplete check never removes already delivered prose. The verifier only covers the declared claims. It does not certify all literal numbers in a free-form answer, issuer accounting policy, visual/OCR extraction, source truthfulness, or investment suitability. The live linked-PDF adapter was tested with a synthetic owner contract; no live issuer fetch or model run is claimed.

## Focused verification

```sh
node --test test/financial-claim-verification.test.mjs test/financial-claim-verification-e2e.test.mjs
```

The single end-to-end scenario runs the existing native PDF importer and existing report delivery path, then launches fresh CLI processes twice. It verifies exact results after restart, unchanged saved answer and Project file hashes, stable inventory pagination, frozen evidence after the operator's original file changes, and rejection after a retained snapshot is tampered with. The core tests cover exact arithmetic, unsupported period/unit/FX, wrong quarter, chart point denominators, source revocation, bounded failures and linked-owner scope delegation.

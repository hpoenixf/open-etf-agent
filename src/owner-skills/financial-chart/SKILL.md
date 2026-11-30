---
name: financial-chart
description: Prepare typed charts from comparable data and retained sources.
---
# Financial Chart Skill · protocol v1

Use for requested graphics or when a chart clarifies comparison, change, or composition. Check data first. Prefer two to four distinct useful graphics. If no period is requested, look for the latest available issuer report; disclose if only older results can be confirmed.

Call the rendering script with one numeric dataset:

    {"dataset":{"kind":"financial-columns","asOf":"2025-09-30","unit":"CNY million","keys":["Q2","Q3"],"series":[{"label":"Revenue","values":[108,120]}]}}

Use supplied data, retained originals, or explicit calculations. No invented values; use null for missing observations. Values align with keys. All ordinary views share one scale and unit.

| kind | data contract |
|---|---|
| financial-columns | Comparable categories; up to four series |
| financial-share | One percentage series; never normalize missing coverage |
| financial-stacked | Same-unit additive groups |
| financial-trend | One dated line |
| financial-multi-line | Two to four same-unit dated lines |
| financial-area | One dated area |
| financial-combo | Two same-unit series: bars then line |
| financial-dual-combo | Dated left bars and right line, different units |
| financial-dual-line | Two dated lines, different units |
| financial-stacked-area-line | Dated additive areas on left; percent line last on right |
| financial-heatmap | Comparable same-unit rows, ordered categories |
| financial-ohlc | Dated true open/high/low/close, not inferred |

Dated charts use ascending YYYY-MM-DD. Dual-axis kinds require each series' `unit`; dataset `unit` is the left unit. Stack two to three nonnegative components, never totals; missing components break the stack. Right share is 0–100%. Use actual units (CNY million, CNY 100 million, %, etc.) and an observed reporting date, not today's date by default. Don't imply causation from overlapping lines.

Retain exact same-run original references in `evidence`; for per-point proof use zero-based indexes:

    {"series":0,"key":0,"ref":"WEB:<manifestSha256>:<page>","quote":"<exact original passage>"}

For exact dated event markers, see events.md. No guessed dates or values.

A source link alone does not prove each value. Mark unverified data; never invent citations. Call the script before publishing, not Mermaid or generic blocks. Correct specific data errors once, or continue with supported prose; layout is not a model parameter.

To place each successfully saved chart inline, put one returned series
`chart-evidence:sha256:…` receipt on a standalone Markdown line under the
relevant heading. Use the exact full receipt once; do not use the chart
integrity hash, abbreviate a receipt, or embed it in prose or a code fence.

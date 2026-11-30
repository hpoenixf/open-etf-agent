For material, dated events on a time plot, pass optional top-level `events` beside
`dataset` and `evidence`: `[{"date":"2026-01-05","label":"Exact short phrase","series":0}]`.
Use the actual day within the plotted date range. Never move it to another day. Use the wording explicitly supplied by the operator,
or add the original same-run `ref` and exact `quote` containing the date and label.
Optional `details` must likewise be present in that text. The renderer uses the
observed value when available; otherwise the vertical leader ends at the time axis
without a value. Hover, focus or tap for details. Unverified or out-of-range events are omitted
without removing the rest of the figure. The visual association is not causation.

When using a single operator-supplied data block, a separate explicit operator
instruction such as `标注 2026-01-05 的「Exact short phrase」` can be carried
to the chart automatically. Do not claim an event rendered just because it is
mentioned in an explanation.

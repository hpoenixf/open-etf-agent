For material, dated events on a time plot, pass optional top-level `events` beside
`dataset` and `evidence`: `[{"date":"2026-01-05","label":"Exact short phrase","series":0}]`.
The date must match an existing plotted non-null observation; do not move events
to another trading date. Use the wording explicitly supplied by the operator,
or add the original same-run `ref` and exact `quote` containing the date and label.
Optional `details` must likewise be present in that text. The renderer uses the
plotted value, puts a labeled vertical leader above it, and shows the date,
event and value on hover, focus or tap. Unverified or unmatched events are omitted
without removing the rest of the figure. The visual association is not causation.

# Announcement correction replay

This fixture contains issuer-disclosed minimum facts and synthetic arrivals.
It does not contain either complete PDF, rendered pages, production logs,
positions or a model response captured from a real account.

The source PDFs were downloaded and their physical page 8 compared on
2026-12-04. `sources.json` records the URLs, original file SHA-256 values,
physical pages and extracted facts. Both cover dates are 2026-09-30 and both
report sent dates are 2026-10-27. The fund's A class is 007299 and C class is
022835; both belong to the same fund and 2026 Q3 reporting period.

| Physical page 8, section 5.4, local government bonds | Original | Corrected |
| --- | ---: | ---: |
| Share of net assets (%) | 0.47 | 0.54 |
| Fair value (CNY) | 43045386.71 | 43045386.71 |

The correction notice dated 2026-10-30 identifies section 5.4 but does not
state the changed number. A notice alone therefore creates no research Run.

`jingguan-2026-q3.json` is a replayable input: notice on A, notice on C, original
facts, corrected facts on A, the same correction on C. All arrival timestamps,
document-list event IDs and the precise traversal sequence are synthetic. The
URLs identify checked public sources; the replay does not claim an observed
production polling sequence. A/C provenance is retained separately from the
fund/report/revision identity.

The parser accepts a trusted host's `source-extracted-minimal-facts@1` record;
it does not independently download a PDF or attest arbitrary supplied facts.
Only the small selected fact files enter the existing source importer. Their
citations are explicitly minimum-fact records with original URLs and physical
pages, not a claim that the full original PDF was available to the model.

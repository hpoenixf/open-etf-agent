# Financial report fixtures

All five PDFs in this directory are original synthetic test materials under the repository's MIT license. Orion and Lyra are fictional. No account, holding or financial facts about a real company are embedded.

`generate.py` reproduces the PDF fixtures with ReportLab. The original synthetic samples cover a change from USD million to USD billion, a disclosed accounting reconciliation, a table whose unit/period header is on the preceding page, an explicit missing value and an image-only scan with no text layer. The scan contains a visible value that must **not** become a text-extracted metric.

The separate `official-catalog.json` contains official source URLs and document metadata only. Real publisher PDFs must stay in an isolated data directory and are not committed here. Acquisition time and SHA-256 are captured when running the original evidence path; catalog entries alone do not count as having read a PDF.

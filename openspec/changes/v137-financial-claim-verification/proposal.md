# 1.0.37 — Retained financial claim verification

## Baseline and ownership

- Common base: `7f2c9676e4505493617a1d62719f165d14b841f3` (main v1.0.23).
- Independent branch: `wip/main-agent-v137-financial-verification`.
- Requested number 1.0.36 shifted to 1.0.37 because existing 1.0.34 work occupied the earlier range; this batch uses 1.0.35–1.0.39.
- Private reference: `hpoenixf/etf-agent` `openspec/specs/research-numeric-claim-verification/spec.md` and independent decimal-checking implementation. Reused the conceptual separation of exact source identity, unit, field, period and coverage; no private GUI, raw data or credentials copied.

## Problem and change

Open already retains native PDF page/cell evidence and provides computed-unverified chart formulas. It lacks an independent declared-claim check of period and units. A number can be arithmetically correct while describing a wrong quarter or wrong currency scale.

Add a read-only host API and standalone CLI to resolve saved manifest evidence and recompute YoY/QoQ, declared margin, conversion and chart points. Verification never reparses/acquires original sources or changes publication state. Missing evidence remains unverified; one bad claim cannot erase unrelated delivered prose.

## Allowed writes

Only new `src/financial-claim-*`, `src/financial-verify-cli.mjs`, financial-claims fixture/tests/demo, this spec, the dedicated docs and handoff. No runtime reader, shared CLI/package, GUI, release version, main, tag or deployment changes.

## Acceptance

- Same synthetic native PDF covers correct values, wrong unit, wrong quarter, and missing page.
- Known lineage identifies exact original, physical page, table/row/column, unit and header.
- Long decimal values use exact arithmetic; precision belongs to the host.
- Existing importer and delivery remain authoritative; cold CLI repeats the same result and makes no Project writes.
- Changed retained bytes are rejected, source unavailability/revocation is visible, and individual statuses/denominators remain auditable.
- Test only directly added core tests and one end-to-end scenario.

## Explicitly unclaimed

No semantic extraction of all numeric prose, OCR/visual validation, cross-document entity/restatement alignment, FX inference, automatic model tool registration, paid/live model validation, release integration, merge or deployment.

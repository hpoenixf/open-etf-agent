# v1.0.24 investigation record

This record keeps failed development checks separate from the final qualification. All data was synthetic and isolated. No failure below is counted as a passed acceptance case.

## Process suite, first complete attempt: 9 passed / 1 failed

Command: `node --test --test-concurrency=1 test/research-recovery-process.test.mjs` with Node 26.11.1.

The external-tool-success-before-checkpoint case returned `ADMISSION_BINDING_MISMATCH`. The test had wrapped the Session object to insert a stop barrier; the existing Admission implementation deliberately binds the exact original Session identity. Removed that wrapper and placed the barrier immediately after the synthetic external response is observed, before the handler returns to the original Host. The production implementation did not need an Admission or Runtime change. The isolated case then passed; that isolated pass was not reported as a complete 10-case pass.

## Process suite, second complete attempt: 9 passed / 1 failed

The corruption case expected two committed parts before intentional corruption but observed zero. At that point the fixture did not print the terminal code on this assertion. The suspected cause was its test-specific 100 ms lease under concurrent workspace load; the receipt does not prove a more precise root cause. Restored the original Session's 1000 ms lease, increased the deliberate post-kill wait to 1100 ms, and added an explicit first-run completion assertion that includes the original run result if this fails again. The next complete process run passed 10/10, including the original external-window case and the corruption case.

## Project path exposed an existing mixed-source bug

The first public demo combined a text index and a PDF and failed `KNOWLEDGE_DOCUMENT_SCOPE`. Project assembly passed the complete Runtime text+PDF allowlist into the text-only knowledge index. The corrected call takes its allowlist from `sources.catalog.documents`, matching the existing Project inspection path. Runtime and PDF scope retain the union. The public CLI cold-start test now executes this exact mixed-source path.

## Deep Project fixture corrections

The first Deep fixture used an ordinary live-provider identity with owner-only connectivity and was correctly rejected as `PROJECT_OWNER_CONNECTIVITY`. It was changed to the already supported owner gateway identity with injected synthetic transport. The next fixture omitted search authorization, so the original Runtime correctly rejected `public_web_search` as unknown; `search: "exa-public-preview"` was explicitly enabled in the synthetic test config. Finally, the legacy `financial-chart-agent@1` fixture used a null cutoff and returned `CHART_DATA_INVALID`; the fixture now discloses and uses a concrete synthetic reporting cutoff. No existing gateway, connectivity or chart validation was relaxed.

## Post-checkpoint source authority review

The first complete 14/14 checkpoint was backed up at remote `77a182fa9f0bf332a8902d66f6138bf8f83d666c`. Review found that a successful ordinary plugin could return a Source-shaped object without being a source-producing tool. Schema validation and consumed-history membership alone were insufficient to promote it to original evidence. Added a match against the original Host acquired-source registry using its existing descriptor validator, including text and PDF/web identity. A real Worker counterexample now shows that the plugin call itself succeeds, the attempted new section is rejected as `DELIVERY_SOURCE_NOT_CONSUMED`, and the earlier valid section survives fresh-process readback. No tool, Host, Result or Admission authority was replaced.

## Qualification

The final combined run after the source-admission correction is a fresh 15-case run, with 15 passed, 0 failed and 0 skipped. The exact TAP output is retained in `v124-qualification.tap`; the source manifest and build/packaged CLI evidence are in `v124-verification.json`. Earlier passing counts were not added together. The supported Node 26.11.1 toolchain was used for qualification; an early Node 24 smoke is not qualification.

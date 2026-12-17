# Offline delivery evaluation / 离线交付测评

Run `npm run -s eval` from a Git source checkout with dependencies installed.
The default deployment archive contains the runtime and the no-key demo, not
the replay CLI or its evaluation-only inputs. To replay a saved receipt, check
out the matching version and pass the original receipt and artifacts as shown
below; you do not need to change the running deployment.

离线回放请在对应版本的 Git 源码目录安装依赖后运行。默认部署包保留运行时和无密钥演示，不包含回放命令和专用输入；无需改动线上部署即可回放已有回执。

```sh
npm run -s eval -- run --output runs/eval
npm run -s eval -- run --case T4 --output runs/eval
```

The first command runs the four public Atlas Notes fixtures; the second runs only T4. Each invocation creates a new evaluation directory (printed on stderr). Stdout is the machine-readable HTTP result. No provider key, live model, GUI or external service is required; localhost TCP must be available.

| File in the new directory | Purpose |
| --- | --- |
| `fixture-run.json` | Local fixture receipts and artifact paths. Keep it next to the artifacts for rechecks. |
| `artifacts/` | The generated report and revision/source data. |
| `http-evaluation.json` | Portable result for an evaluation consumer. Same raw four-case contract as `npm run -s evaluate`; no local directory or report text. |
| `eval-observations.json` | Local metadata-only correlation: each case, runtime run ID, receipt, readback status and timeline summary. Not part of the portable result contract. |

To independently re-read the stored bytes, use the original CLI. Substitute the directory printed by the run:

```sh
npm run -s evaluate -- --input runs/eval/eval-EXAMPLE/fixture-run.json
npm run -s eval -- compare runs/eval/eval-BASE/http-evaluation.json runs/eval/eval-NEXT/http-evaluation.json
```

Each executed case checks report bytes and content type against the receipt, revision identity, original source windows and attachment inventory over actual loopback HTTP. A failed readback is not a partial pass. With `--case T4` the other three remain `not-run`: one passed check is not a four-case pass. Comparison lists each case; a case skipped in either run is not comparable. A regression means the same case changed from passed to failed. Comparing saved results does not rerun the checks. Use recordings from the same fixture definitions and code/configuration relevant to your experiment. These are local unsigned receipts, not proof of origin.

Exit codes: **0** successful command (for comparison: no comparable regression), **1** unsuccessful selected case or comparable regression, **2** invalid invocation/input or runner setup error. Read the comparison coverage as well as its exit code. This is a scripted artifact-delivery check, not a score for research, model quality or financial accuracy; all cases retain `semanticStatus: unreviewed`.


For a review comment, request the Markdown view of the same saved comparison:

```sh
npm run -s eval -- compare baseline/http-evaluation.json candidate/http-evaluation.json --format markdown
```

It shows comparable cases out of four and a before/after/change row for each
case. When none overlap, it says no cases can be compared; the existing
`compare` command still exits 0 unless there is a comparable regression. JSON
remains the default, and `compare-replay` is unchanged. The table reports
fixture delivery checks only, not scores, model quality, or report contents.

## Reading the diagnosis / 如何排查

Compare three independent fields for each case: `runtime.status` tells whether the producer completed; `evaluation.status` tells whether the published report and evidence could be read back; `timeline.status` tells whether a matching local lifecycle log was observed. A report can pass even if the timeline is unavailable: observing it is not a prerequisite for delivery. `not-run`, `unavailable`, `incomplete` and `mismatch` are kept distinct. Timeline entries are observations before settlement, not an independent terminal decision. For diagnosis, the sidecar counts scripted fixture proposals and tool results; those counts are not live model calls or billed usage. The sidecar does not carry prompt text, source content, report body, paths, web URLs, or credentials and is not sent anywhere. This CLI does not configure or verify Langfuse.

## Replay and compare saved fixture runs

Pass the same local `fixture-run.json` produced by `eval run` or accepted by `evaluate --input`. The replay command reads saved Run artifacts directly. A listener is unnecessary, so an existing fixture capture can be replayed in an offline environment. To make a new synthetic capture without the HTTP check, use the original scripted fixture runner:

```sh
mkdir -p runs
sample="$(mktemp -d "$(pwd)/runs/eval-replay.XXXXXXXX")"
npm run -s demo -- --case document-compare --output "$sample/artifacts" > "$sample/fixture-run.json"
npm run -s eval -- replay "$sample/fixture-run.json" > "$sample/baseline.json"
npm run -s eval -- replay "$sample/fixture-run.json" > "$sample/candidate.json"
cmp "$sample/baseline.json" "$sample/candidate.json"
npm run -s eval -- compare-replay "$sample/baseline.json" "$sample/candidate.json"
```

By default the command reads the `artifacts` sibling of the capture. For a moved recording, pass `--artifact-root <directory>` and keep the individual Run directory names. For comparisons, provide two replay bundles covering the same checked-in fixture definitions. Only the bundles are needed after replay. Neither command executes a model, tool call, or semantic review.

| Per-case field | Recorded evidence and judgement |
| --- | --- |
| `body` | Saved Markdown byte length and exact match to its original report receipt. |
| `charts` | Verified registered SVG attachment count and byte integrity. Fixtures without registered SVGs are `not-requested`. |
| `citations` | Revision-bound snapshots matched to the original public fixture pages, plus their references in saved Markdown. A missing body keeps verified snapshot counts and leaves body binding unavailable. |
| `toolResults` | Counted tool outcomes from the Run-bound local timeline. Missing or incomplete observations retain their own status. |
| `timing` | Recorded case wall time where supplied by the CLI, with separately labeled model and tool spans. Older captures retain available step timings and leave wall time null. |
| `failure` | A fixed runtime category and a separate primary replay failure category. Independent field judgements keep additional failures visible. |

The versioned `open-etf-eval-replay@1` projection includes only fixed case IDs, result categories, counts and timings. It excludes prompts, answer text, chart data, source content, URLs, local paths, private Run identifiers, content hashes and raw logs. `caseSetSha256` identifies the public fixture definitions and their original documents. The comparison checks each field independently and preserves the denominator of four. A skipped case stays `not-run`, and the result shows whether comparable coverage is complete, partial or absent.

The local replay verdicts are `success`, `partial`, `missing-evidence`, `failed`, and `not-run`. A missing or mismatched saved body yields `failed`; a verified body with a missing citation check yields `missing-evidence` for a completed Run. Other unresolved checks or a failed Run with usable body yield `partial`. A valid bundle prints all verdicts and exits 0. Comparison exits 1 on a comparable regression or zero comparable cases, and 2 on invalid input. Timing variation appears in the dimension comparison without gating the verdict.

To reproduce the four outcome classes with fixed local fault conditions, run `node --test test/eval-replay.test.mjs`. This contract covers the public synthetic Eval cohort and its stored SVG attachments. Live qualification export, hosted chart views, chart rendering, and model-answer scoring are outside the replay contract.

## Export a recorded live qualification campaign

```sh
npm run -s eval -- export-live ./campaign.json ./private-receipts CANDIDATE_GIT_SHA
```

This read-only command converts the 200-case qualification manifest and its
operator-owned ledger into `open-live-evaluation@1`. It does **not** dispatch,
retry, query the provider, charge, read report text, or export the manifest's
prompts. Run IDs and pseudonymous trace IDs can still be sensitive operational
metadata; keep the bundle private unless independently cleared for publication.

The output distinguishes exact cold body readback, a weaker readback without
restart, local timeline evidence, a stored Jaeger trace that was queried, and
objective checks on individual claims. Matching a numeric component or an
original PDF page does not assess the overall answer. Semantic status stays
unreviewed. Receipt evidence from other candidate commits is not counted for
the selected commit, and unresolved attempts are never treated as passes.

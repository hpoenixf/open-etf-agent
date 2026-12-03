# Optional semantic evaluation of frozen answers

Candidate **1.0.38** extends the existing offline evaluation with a separate
DeepEval process. The stable package remains 1.0.23. The original replay still
checks stored delivery/evidence and makes zero model calls. Semantic evaluation
does not start, resume, or rerun the original Agent.

## End-to-end use

Use the repository's supported Node 26.x runtime (this candidate was checked on
26.11.1). Install Python evaluation dependencies in their own environment:

```sh
python3 -m venv /absolute/evaluator-venv
/absolute/evaluator-venv/bin/python -m pip install -r src/semantic-evaluation-requirements.txt
```

The pinned optional package is `deepeval==4.3.7`. It is not an npm dependency,
runtime dependency, import in the Agent process, or prerequisite for replay.
The standard build copies the worker and requirements with the existing `src`
assets. No framework patch or fake replacement package is used.

First select an **already saved** recording from the existing evaluation CLI.
Freeze its exact approved answer and cited-page bytes:

```sh
npm run -s eval -- freeze-samples \
  --recording /absolute/eval-run/fixture-run.json \
  --output /absolute/eval-run/approved-samples.json \
  --approve-samples
```

The response returns the absolute path, SHA-256, total denominator, and number
of ready cases. Copy that exact returned digest into the next command. Existing
files are never overwritten. Missing cases remain in the frozen denominator.

```sh
npm run -s eval -- semantic \
  --samples /absolute/eval-run/approved-samples.json \
  --sha256 RETURNED_APPROVED_SHA256 \
  --judge fixture --python /absolute/evaluator-venv/bin/python \
  --output /absolute/eval-run/adapter-check.json
```

This runs the **real DeepEval metric implementations** with scripted synthetic
verdicts. The receipt explicitly says `purpose: "adapter-contract-only"`,
`judgeKind: "fixture"`, and `semanticStatus: "unreviewed"`. It proves that the
adapter runs; its score is not evidence of answer quality. Fixture mode rejects
datasets that the trusted host has not identified as synthetic.

For actual semantic scoring, freeze with `--allow-external-judge` as well as
`--approve-samples`, then explicitly select and authorize the evaluation model:

```sh
npm run -s eval -- semantic \
  --samples /absolute/eval-run/approved-external-samples.json \
  --sha256 RETURNED_APPROVED_SHA256 \
  --judge openai-compatible \
  --base-url https://YOUR_JUDGE_ENDPOINT/v1 --model YOUR_JUDGE_MODEL \
  --key-env ETF_EVAL_API_KEY --approve-external-judge \
  --python /absolute/evaluator-venv/bin/python \
  --threshold 0.5 --timeout-ms 60000 \
  --output /absolute/eval-run/semantic-results.json
```

Supply the chosen credential through that evaluator-only environment variable.
The subprocess receives only the explicitly selected credential, not the
Agent's environment or provider keys. It runs in a new temporary working
directory with Python isolated mode and DeepEval telemetry disabled. The HTTP
adapter accepts HTTPS (or explicit loopback HTTP), refuses redirects, makes no
automatic provider retries, and requires a model supporting structured JSON
responses. An unavailable judge never falls back to the scripted judge.

The standalone equivalents are `node src/semantic-eval-cli.mjs freeze ...`
and `node src/semantic-eval-cli.mjs evaluate ...`. Exit status is 0 when all
cases pass, 1 when results contain a failure/skip/unavailable/partial case, and
2 for invalid input or an approval/digest error. A partial result is still
written to the requested immutable output path.

## Metrics and exact meaning

| Result key | Implementation | Evaluated input |
| --- | --- | --- |
| `answer_relevancy` | DeepEval `AnswerRelevancyMetric` | Frozen user question and answer |
| `citation_faithfulness` | DeepEval `FaithfulnessMetric` | Frozen answer and **only its cited page texts** |

Citation faithfulness here means grounding against the selected cited pages.
It does not prove individual inline citation placement or the truth of an
issuer's source. The existing replay remains responsible for structural
citation/evidence binding. The metric receives the exact delivered answer,
including its source appendix, rather than a newly generated answer.

Every metric result contains `metric`, `status`, nullable `score`, `threshold`,
and bounded `reasonCode`. Case results retain the original case ID, answer
hash and source IDs. Model-generated explanations, raw prompts, source text,
stderr and provider error bodies are not copied into result receipts.

| Condition | Metric state | Score / denominator treatment |
| --- | --- | --- |
| Judge score meets threshold | `passed` | Included in scored denominator |
| Judge score below threshold | `failed` / `BELOW_THRESHOLD` | Included in scored denominator |
| Unrecorded answer or no cited evidence for faithfulness | `skipped` | Retained in total denominator; excluded from eligible/scored |
| Python/package/version/credential unavailable | `unavailable` | Retained in eligible denominator; no invented score |
| Evaluator crash, timeout, bad protocol, metric exception | `failed` with error code | Counted in `errors`; score remains null |

The report exposes total, eligible, scored, passed, failed, errors, skipped,
unavailable and mean separately for each metric. It never substitutes zero for
an unavailable evaluator or removes failed questions from the total. A case
with some passing and some skipped metrics is `partial`. A judged score is a
review, not a proof of correctness; `semanticQualityVerified` remains false.

## Frozen sample and process contracts

`approveSemanticSamples({cases, source, approveSamples, externalJudgeAllowed, evaluator})`
is the trusted-host API for other **already frozen, authorized** samples. The
host owns that authorization; a model response or an input file cannot grant
it. `saveSemanticSamples` publishes once; `loadSemanticSamples` requires the
exact approved file SHA-256. The source binding includes the source snapshot
digest, case-set digest, source kind and synthetic flag. Each ready answer and
every cited page has an independently checked hash. The built-in freezer
reuses the existing replay and content-addressed revision reader, and does not
acquire a URL, parse a PDF, or read unrelated owner data.

Bounds are 128 cases, 64 cited pages per case, 1.5 MiB per serialized sample,
and 16 MiB for the frozen dataset. Parent readers reject symlinks and changing
files. The worker reads one bounded request from stdin and returns exactly one
`semantic-evaluator-response@1` JSON object. Each eligible case gets its own
process. The parent validates case identity, metric names, finite [0,1] scores,
thresholds and states before including a result. Time/output limits terminate
the process group; remaining questions still receive explicit results.

`evaluateSemanticSamples(...)` also accepts a trusted-host `adapter` with a
name, executable and argument array. Its name must match the evaluator named
in the frozen approval (default `deepeval`). No shell is used. This is the replacement seam
for other isolated evaluators implementing the same protocol; no arbitrary
package is imported in the Agent process. This candidate ships one completed
adapter, DeepEval. It does not claim a Ragas implementation.

## Reproduce the focused acceptance

```sh
SEMANTIC_TEST_PYTHON=/absolute/evaluator-venv/bin/python \
  node --test --test-concurrency=1 \
  test/semantic-evaluation.test.mjs test/semantic-evaluation-deepeval.test.mjs
node --test test/public-eval-cli.test.mjs
```

The first command runs six checks, with zero skips when the pinned evaluator
is installed. One full scenario creates the native four-case recording,
freezes it, starts real DeepEval in fresh processes, then breaks/removes the
evaluator, checks unchanged replay/sample bytes, and runs a fresh native Agent
case. A controlled loopback HTTP judge separately exercises the actual HTTP
adapter, including below-threshold scores; it is not an external LLM quality
assessment. The three existing public-evaluation checks cover the only shared
CLI file changed by this candidate.

No live judge endpoint, private sample export, production integration or
semantic-quality claim is included in this acceptance. No GUI is changed.

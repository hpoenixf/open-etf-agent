"""Optional DeepEval subprocess. Reads one approved frozen sample on stdin.

The fixture judge exercises the REAL installed DeepEval metrics, but supplies
scripted verdicts. Its result is explicitly contract-only, never semantic proof.
"""
import contextlib
import importlib.metadata
import io
import json
import math
import os
import sys
import urllib.parse
import urllib.request

METRICS = ("answer_relevancy", "citation_faithfulness")
os.environ["DEEPEVAL_TELEMETRY_OPT_OUT"] = "YES"
os.environ["DEEPEVAL_DISABLE_PROGRESS_BAR"] = "YES"


def entry():
    raw = sys.stdin.buffer.read(2 * 1024 * 1024 + 1)
    if len(raw) > 2 * 1024 * 1024:
        raise ValueError("request too large")
    request = json.loads(raw)
    if request.get("schemaVersion") != "semantic-evaluator-request@1":
        raise ValueError("invalid request")
    sample, judge_config, threshold = request["case"], request["judge"], request["threshold"]
    response = {"schemaVersion": "semantic-evaluator-response@1", "caseId": sample["caseId"],
                "evaluator": {"name": "deepeval", "version": "unavailable"},
                "judgeKind": judge_config["kind"], "metrics": []}

    def row(metric, status, code, score=None):
        return {"metric": metric, "status": status, "reasonCode": code,
                "threshold": threshold, "score": score}

    def unavailable(code):
        response["metrics"] = [row(name, "skipped", "MISSING_CITED_EVIDENCE")
                               if name == "citation_faithfulness" and not sample["citations"]
                               else row(name, "unavailable", code) for name in METRICS]
        return response

    try:
        version = importlib.metadata.version("deepeval")
        response["evaluator"]["version"] = version
        if version != "4.3.7":
            return unavailable("EVALUATOR_VERSION_UNSUPPORTED")
        from deepeval.metrics import AnswerRelevancyMetric, FaithfulnessMetric
        from deepeval.models.base_model import DeepEvalBaseLLM
        from deepeval.test_case import LLMTestCase
    except (ImportError, importlib.metadata.PackageNotFoundError):
        return unavailable("EVALUATOR_DEPENDENCY_MISSING")

    class FixtureJudge(DeepEvalBaseLLM):
        def load_model(self):
            return self

        def get_model_name(self):
            return "scripted-synthetic-adapter-contract"

        def generate(self, prompt, schema=None, **kwargs):
            if schema is None:
                raise ValueError("schema required")
            fields = schema.model_fields
            if "statements" in fields:
                value = {"statements": [sample["actualOutput"]]}
            elif "claims" in fields:
                value = {"claims": [sample["actualOutput"]]}
            elif "truths" in fields:
                value = {"truths": [item["text"] for item in sample["citations"]]}
            elif "verdicts" in fields:
                verdict = "no" if "ADAPTER_TEST_UNSUPPORTED" in sample["actualOutput"] else "yes"
                value = {"verdicts": [{"verdict": verdict, "reason": "Scripted adapter acceptance verdict; not semantic evidence."}]}
            elif "reason" in fields:
                value = {"reason": "Scripted adapter acceptance only."}
            else:
                raise ValueError("unsupported schema")
            return schema.model_validate(value)

        async def a_generate(self, prompt, schema=None, **kwargs):
            return self.generate(prompt, schema, **kwargs)

    class HttpJudge(DeepEvalBaseLLM):
        def load_model(self):
            return self

        def get_model_name(self):
            return judge_config["model"]

        def generate(self, prompt, schema=None, **kwargs):
            if not isinstance(prompt, str) or schema is None:
                raise ValueError("text schema required")
            body = {"model": judge_config["model"], "messages": [{"role": "user", "content": prompt}],
                    "response_format": {"type": "json_schema", "json_schema": {
                        "name": schema.__name__, "schema": schema.model_json_schema()}}}
            http_request = urllib.request.Request(judge_config["baseUrl"].rstrip("/") + "/chat/completions",
                data=json.dumps(body).encode("utf-8"), method="POST", headers={
                    "Content-Type": "application/json", "Authorization": "Bearer " + os.environ["ETF_SEMANTIC_JUDGE_KEY"]})
            # No package/provider retry. Parent owns the bounded process deadline.
            class NoRedirect(urllib.request.HTTPRedirectHandler):
                def redirect_request(self, req, fp, code, msg, headers, newurl):
                    return None
            with urllib.request.build_opener(NoRedirect).open(http_request, timeout=20) as http_response:
                raw_reply = http_response.read(256 * 1024 + 1)
            if len(raw_reply) > 256 * 1024:
                raise ValueError("judge response too large")
            reply = json.loads(raw_reply)["choices"][0]["message"]["content"]
            return schema.model_validate(json.loads(reply))

        async def a_generate(self, prompt, schema=None, **kwargs):
            return self.generate(prompt, schema, **kwargs)

    if judge_config["kind"] == "fixture":
        judge = FixtureJudge()
    elif judge_config["kind"] == "openai-compatible":
        parsed = urllib.parse.urlparse(judge_config.get("baseUrl", ""))
        if (parsed.scheme != "https" and not (parsed.scheme == "http" and parsed.hostname in ("127.0.0.1", "::1", "localhost"))) or parsed.username or parsed.password or parsed.query or parsed.fragment:
            return unavailable("JUDGE_CONFIGURATION_INVALID")
        if not judge_config.get("model"):
            return unavailable("JUDGE_CONFIGURATION_INVALID")
        if not os.environ.get("ETF_SEMANTIC_JUDGE_KEY"):
            return unavailable("JUDGE_CREDENTIAL_MISSING")
        judge = HttpJudge()
    else:
        return unavailable("JUDGE_CONFIGURATION_INVALID")

    # The faithfulness metric sees ONLY the pages cited by the frozen answer.
    # It assesses answer grounding, not whether each individual citation marker
    # is placed correctly; original replay retains the structural citation checks.
    case = LLMTestCase(input=sample["input"], actual_output=sample["actualOutput"],
        retrieval_context=[f"[{item['sourceId']}; physical page {item['page']}] {item['text']}"
                           for item in sample["citations"]])
    for name, cls in (("answer_relevancy", AnswerRelevancyMetric), ("citation_faithfulness", FaithfulnessMetric)):
        if name == "citation_faithfulness" and not sample["citations"]:
            response["metrics"].append(row(name, "skipped", "MISSING_CITED_EVIDENCE"))
            continue
        try:
            metric = cls(threshold=threshold, model=judge, include_reason=False, async_mode=False, eval_mode="llm")
            metric.measure(case, _show_indicator=False)
            score = float(metric.score)
            if not math.isfinite(score) or score < 0 or score > 1:
                raise ValueError("invalid metric score")
            response["metrics"].append(row(name, "passed" if score >= threshold else "failed",
                "MEETS_THRESHOLD" if score >= threshold else "BELOW_THRESHOLD", score))
        except Exception:
            response["metrics"].append(row(name, "failed", "EVALUATOR_METRIC_FAILED"))
    return response


if __name__ == "__main__":
    try:
        # Keep stdout a single protocol message, even when a dependency prints.
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            result = entry()
        sys.stdout.write(json.dumps(result, ensure_ascii=False) + "\n")
    except Exception:
        sys.stderr.write("EVALUATOR_PROCESS_FAILED\n")
        sys.exit(2)

# v1.0.13 candidate / 候选版本验证范围

- Public implementation: [PR #88](https://github.com/hpoenixf/open-etf-agent/pull/88) at [3e94dee](https://github.com/hpoenixf/open-etf-agent/commit/3e94dee6e66c2e93d55c62bdcccd9b4dcc2fcd6b). [Verify](https://github.com/hpoenixf/open-etf-agent/actions/runs/46393430438) passed for that implementation pin, not the final packaging commit.
- [Offline comparison report](../etf-comparison-report.md): validated local JSON/CSV snapshots can produce self-contained HTML with the calculation inputs, formulas, and input digests. Default JSON remains unchanged. No live data, automatic PDF extraction, or investment accuracy verification is implied.
- Conversation history results are reused within a single read request. The ordered chart helper covers only same-run committed chart receipts; this is not proof of hosted GUI deployment.
- The final packaged candidate, live runtime cohort and hosted deployment are separate checks and are not claimed here.

- 输入是已整理的本地 JSON/CSV；可离线导出带输入、公式和文件校验值的 HTML，默认 JSON 不变。不自动取数或解析财报。
- 会话优化复用一次请求内的历史结果。图表排序辅助代码仅处理同一次运行已提交的图表，不代表托管界面已上线。
- 上述 CI 只对应固定实现提交；最终打包、真实运行验收、托管部署分别核验。

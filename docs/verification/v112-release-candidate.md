# v1.0.12 candidate qualification and limits / 候选版本验证范围与限制

- Implementation pin: [a26ed2d](https://github.com/hpoenixf/open-etf-agent/commit/a26ed2d87de4e2991fc9d0351ca509c5b97dc09e) ([chart PR #87](https://github.com/hpoenixf/open-etf-agent/pull/87)).
- On supported time-series charts, evidenced events have a marker and vertical guide at their actual date, including an event between observed dates. No observation is synthesized. Category-based combo charts still require a matching category and observed value. Dual axes allow series with different units to be read against their own scale.
- [Implementation CI Verify](https://github.com/hpoenixf/open-etf-agent/actions/runs/46354381486) applies to the implementation pin, not this packaging change. An isolated HTTP run using the staged build and a scripted gateway checked the saved answer and chart after reopening; local Chromium checked the exported PNG. Those checks used no paid model calls. They do not establish live-model behavior or production deployment.
- This version scope is chart delivery. It does not include an Owner-only guest preview rollout or enable a public guest service.

时间序列图把有证据的事件标在其实际日期，即使该日没有观测值也不会补造数据；分类联动图仍要求匹配类目和已有数值。不同单位使用独立纵轴。实现提交通过 GitHub Verify；预发构建的隔离 HTTP 回读和本地 Chromium 图片导出均未调用付费模型，不代表真实模型验收或已部署生产。本次版本只打包图表能力，不包含访客入口上线。

# Fundlix 2.0：架构路线图

[总览](v1-to-v2.zh-CN.md) · [English](v2-architecture.md) · [2.0](https://github.com/hpoenixf/fundlix/milestone/5) · 跟踪 [#428](https://github.com/hpoenixf/fundlix/issues/428)

## 用户结果

通过真实 CLI 得到可回读的结果；评测恢复不重发原请求，入口权限清楚。

## 必需内容和顺序

先验真实 CLI 和固定结果，再基于同一结果验证评测中断恢复与用量核对 [#398](https://github.com/hpoenixf/fundlix/issues/398)。宣称某项能力开放之前，验证工具副作用、并发、审批与入口权限 [#401](https://github.com/hpoenixf/fundlix/issues/401)。模拟结果与 HTTP 成功不能替代真实链路。

## 2.0 退出条件

中断并恢复评测，核对原结果身份不变、没有未授权重派；用量未知不记零；对支持入口分别测试拒绝和明确授权。记录固定版本及未验收场景。

## 不阻塞 / 外部友好候选

可独立认领：合成用量示例 [#423](https://github.com/hpoenixf/fundlix/issues/423)、记忆测试样例 [#424](https://github.com/hpoenixf/fundlix/issues/424)。这两项标记为 `help wanted` 和 `future`，不阻塞 2.0，不计入新人池。SEC 官方数据核心接入由内部推进 [#417](https://github.com/hpoenixf/fundlix/issues/417)；Alpaca/FRED 需先确认条款，属于可选 [#418](https://github.com/hpoenixf/fundlix/issues/418) [#419](https://github.com/hpoenixf/fundlix/issues/419)；Yahoo 仅做可行性核查 [#420](https://github.com/hpoenixf/fundlix/issues/420)。

## 状态

这是范围与验收计划，非交付声明。以合入记录、固定版本验收和公开回读为准。候选须先查重，可打「外部友好」补充标签；它们不占现有新人池：简单 [#385](https://github.com/hpoenixf/fundlix/issues/385) / [#408](https://github.com/hpoenixf/fundlix/issues/408) / [#409](https://github.com/hpoenixf/fundlix/issues/409)；中等 [#357](https://github.com/hpoenixf/fundlix/issues/357) / [#386](https://github.com/hpoenixf/fundlix/issues/386) / [#405](https://github.com/hpoenixf/fundlix/issues/405) / [#406](https://github.com/hpoenixf/fundlix/issues/406)；功能 [#387](https://github.com/hpoenixf/fundlix/issues/387) / [#388](https://github.com/hpoenixf/fundlix/issues/388) / [#407](https://github.com/hpoenixf/fundlix/issues/407)。

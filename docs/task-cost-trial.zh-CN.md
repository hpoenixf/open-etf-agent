# 核对辅助任务的用量与费用

这是独立的本机试验。现有默认模型、请求路径、发布清单和单题请求上限保持不变。CLI 不读取密钥，不发请求，不替缺失记录补跑。

## 复现十题演算

```sh
node --input-type=module -e "import {trial} from './test/fixtures/task-cost-trial.mjs';console.log(JSON.stringify(trial()))" | node src/evaluation/task-cost-cli.mts compare
node --test test/task-cost.test.mjs
```

两组复用十道合成题的顺序、题目和评分规则摘要。仅替换标题任务的示例牌价与耗时。演算得到 2550 和 1400 微美元，逐题耗时相加为 7500 和 4000 毫秒。这些数字用于验证计算。样例中的质量结果也是预置值，没有评阅真实回答，无法证明真实降本、延迟或质量。reportedBilledTarget 为 false。

## 核对已有回执

```sh
node src/evaluation/task-cost-cli.mts run < "$PRIVATE_RUN"
node src/evaluation/task-cost-cli.mts compare < "$PRIVATE_COMPARISON"
```

输入格式见 [合成数据](../test/fixtures/task-cost-trial.mjs)。单次运行提供 runId 与 attempts。宿主按原 Run 和物理请求序号关联 CLI usageDiagnostics，或使用 ticketDiagnostic 提取已完成的 Admission 用量。另行提供任务、提供方和模型别名、耗时、是否重试或回退、缓存计数、单次账单或价目。不得传入原答、密钥或个人标识。缺失字段用 null。缓存命中是输入的子集，计费公式为普通输入单价乘未命中数，加缓存单价乘命中数，再加输出费用。价目单位为每 Token 百万分之一货币单位。实付优先。未知费用单列，各币种分开汇总。相同序号的相同记录只计一次，内容冲突直接拒绝。

对照须使用同一已核验计划的 candidateSha 和 cases，两组各十条独立 Run。上游负责验证原始账单、归属、题目、原答和质量判定。这里检查候选提交、顺序、题目摘要、评分规则摘要、请求分母及币种。elapsedMs 是单题端到端耗时，不能用并发请求的耗时总和替代。缺项或混币时不判断 20% 目标。账单达标还要求两组均有完整实付记录及逐题关键约束和证据通过。工具不会据此启用任何模型。

## 试验与回退

auxiliaryTrial 仅供已授权宿主注入适配器。title、summary 和 memory-candidate 可以分别指定，先只试 title。research 保留主模型，calculation 留在本机。缓存需要显式开关和提供方支持。个人数据禁止切换提供方。每次调用前检查授权并从本次试验共享额度预留最大费用。仅明确未发出的辅助请求可回退到主模型，再次检查预算与授权。超时保留预留额且不重发，异常超额结算会阻止后续派发。

试验内存额度只适用于单进程对照，宿主仍负责持久预算、真实授权和原生回执。移除辅助配置并关闭缓存即可恢复主模型。停用试验时，对已有未知结果只读对账。

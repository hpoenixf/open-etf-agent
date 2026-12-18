# 用 50 万元合成家庭核对养老金空档

这是 [#287](https://github.com/hpoenixf/fundlix/issues/287) 的离线计算切片。它不访问模型、数据库或真实账户，不预测法定养老金，不给收益保证。除明确的零回报和零通胀外，其他利率设定一律拒算。

```sh
node src/finance/planning/retirement-gap-cli.mts --example
node src/finance/planning/retirement-gap-cli.mts --example --pause-first-year
node --test test/retirement-gap.test.mjs
```

合成家庭有 50 万元现金，其中 32 万已留作应急和学费，养老本金从 18 万元起算。50 岁到 60 岁前每月末存 3,000 元，停工时预计 54 万元。60 岁开始每月生活费 8,000 元，65 岁开始每月领 3,000 元，试算到 70 岁前。前 60 个月需从资产提取 48 万，后 60 个月需要 30 万，停工时共需 78 万。按原方案缺 24 万；工作阶段需存 5,000 元/月，比当前假设多 2,000 元。原计划从停工后第 73 个月第一次不足。

只暂停前 12 个月的储蓄，假设那一年的生活费另有来源，停工时预计只剩 50.4 万元，缺 27.6 万元。差额 3.6 万元正是第 1–12 个月各少存 3,000 元。还剩 108 次储蓄时，最低月存额为 5,555.56 元。这个数字不是对用户储蓄能力的判断。

用 `--input FILE`（或 `--input -` 读取标准输入）可核对手填情景。示例输入格式：

```json
{
  "schemaVersion": "retirement-gap@1",
  "currency": "CNY",
  "annualNetReturnBps": 0,
  "annualInflationBps": 0,
  "currentAge": 50,
  "stopWorkAge": 60,
  "planThroughAge": 70,
  "availableRetirementPrincipal": "180000.00",
  "monthlySaving": "3000.00",
  "monthlySpending": "8000.00",
  "pension": { "kind": "specified", "startsAtAge": 65, "monthlyAmount": "3000.00" }
}
```

- 金额为人民币十进制字符串，最多两位小数。输出均为整分字符串；最低储蓄额向上取到分，不偷偷四舍五入。
- `planThroughAge` 不含该年龄第一月。每期养老金和生活费以同月合计；后续收入不能补回已经发生的缺口。若确认本次不计养老金，填 `"pension": { "kind": "excluded" }`。漏填不等于零。
- 当前已达到停工年龄时从当前年龄试算，只报告能覆盖多少个月、哪月首次不足，不反推不存在的月供。不推断试算截止后的资金。
- 暂停储蓄可指定 `"savingPause": { "firstMonth": 1, "lastMonth": 12, "livingCostsFundedSeparately": true }`；月份以计算开始计数，包含两端。需另外核对生活费，不自动调减本金。
- 这个切片不引入多成员、不同阶段生活开支、非零回报或通胀、持久方案、工作台与跨城数据。

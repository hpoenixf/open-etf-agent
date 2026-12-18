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

## 先看规则，再确认这份合成试算

如果想把这次示例的输入和规则版本留给以后核对，在仓库根目录运行三步。命令只接受内置合成方案（`baseline` 或 `pause-first-year`），不读取账户、不发起模型请求，不写工作台或账本。

```sh
node src/finance/planning/retirement-review-cli.mts preview pause-first-year > preview.json
# 打开 preview.json，核对样例来源、输入、规则和访谈说明，复制其中的 previewSha256。
node src/finance/planning/retirement-review-cli.mts confirm preview.json --approve '<刚核对的 previewSha256>' > receipt.json
# 一并保留 receiptSha256，重开时使用之前记下的值，不从待核文件里重新取值。
node src/finance/planning/retirement-review-cli.mts read receipt.json --sha256 '<此前记下的 receiptSha256>'
```

预览不会执行试算。确认时只执行仓库内置、源码摘要已核对的退休计算；同一个预览会生成相同回执。回执分开记录计算版本和人生问法的修订，也保留合成数据来源及 12 个月停存的结果摘要。预览生成后若换了问法、算式或样例，请重新查看并确认。停用该包后不能新建或确认，但已保存的原回执仍可读。

重开只显示原记录，不用现有规则替算。它会告诉你本机计算规则与旧记录相同、已更换还是不可核对。摘要能帮助核对两份文件是否仍对应同一次确认，不验证身份或外部事实，也不是私人方案的长期留存功能。这里不会替你保存文件；示例里 `>` 是由你选择保存路径。

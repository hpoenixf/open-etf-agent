# 保单、家庭保障与投资压力核对

从仓库根目录运行。以下示例只用合成材料，金额单位为分。请勿在共享工作区保存真实保单、身份信息、健康资料或持仓。

## 从两页文本到缴费日历

```sh
umask 077
work=$(mktemp -d)
work=$(cd "$work" && pwd -P)
mkdir -m 700 "$work/book"
node fixtures/protection/examples.mjs policy > "$work/request.json"
node src/finance/planning/policy-cli.mts "$work/book" "$work/request.json" > "$work/preview.json"
cat "$work/preview.json"
```

pages 按物理页顺序排列，第一页编号为 1。预览只保留文档摘要、字段出处和限定格式的值。人员只支持 member-A 形式的代号。可传入 suggestions 作为待核候选，页码和值须与原文一致。扫描页用 null 占位，人工录入或修订用 corrections 数组，例如 `[{"field":"premiumCents","page":2,"value":"90000"}]`。无法核对时先处理 issues，重新预览。

核对预览中的保费、缴费起止日、保障期和角色后，可在 15 分钟内执行以下确认。放弃时将 confirm 换成 cancel。

```sh
node -e 'const {id,revision}=require(process.argv[1]); console.log(JSON.stringify({action:"decide",id,revision,choice:"confirm"}))' "$work/preview.json" > "$work/decision.json"
node src/finance/planning/policy-cli.mts "$work/book" "$work/decision.json"
echo '{"action":"calendar","policy":"term-1"}' > "$work/calendar.json"
node src/finance/planning/policy-cli.mts "$work/book" "$work/calendar.json"
```

示例缴费日期为 1 月 31 日、2 月 28 日、3 月 31 日。修订时更换请求 id，将 previous 指向已确认的 card.revision。过期、冲突和已取消的预览不能覆盖已确认版本。按保单和到期日去重，每次只读取最新版日历。reminderReview 表示提醒需另行确认，不启动调度或投递。

## 三种可复算的情景

```sh
for kind in protection surrender calls; do
  node fixtures/protection/examples.mjs "$kind" |
    node src/finance/planning/compare-cli.mts "$kind" - > "$work/$kind.json"
  node src/finance/planning/compare-cli.mts verify "$work/$kind.json"
done
```

- protection 按每月对应日分别核对遗属、康复和长期照护。一次性给付只计首期。已清偿贷款、专用教育金和已在其他预算计入的费用不重复抵扣。报销限额单列。缺合同依据或金额时只显示已知缺口，完整缺口留空。
- surrender 以用户指定退保日为终点，使用原表的文档摘要、页码和行号。保证和演示分别提供完整给付表，只共用合同保费。身故给付不计入退保。回本日取累计现金流最后一次为负后的首个非负日期。ACT/365 年化按实际间隔计算，示例相隔 365 天由 1 万元至 1.05 万元，对应约 5%。多次变号、无根、币种或日期缺失均不强报单一收益率。
- calls 按通知编号只接纳最新修订。100 万元承诺已缴 60 万元，剩余 40 万元含已通知的 10 万元。期初现金用截至基准日的可用余额，已收分配单列，预计分配不补缺口。付款确认后重算实缴和应付。提醒候选沿用稳定编号，发送次数为零。

## 持仓变化如何影响家庭目标

```sh
node fixtures/protection/examples.mjs risk > "$work/risk.json"
node src/finance/planning/goal-risk-cli.mts "$work/risk.json" "$PROJECT_DIR" "$PROJECT_UUID"
```

使用独立测试项目及已确认的 fixtures/portfolio-ledger/january.json。按 ../portfolio-desk/README.md 显式授权，三只合成基金的市场、代码和份额可从 examples.mjs 的 holdings 函数获取。未确认草稿、失效授权和不匹配的版本均会被拒绝。将 version 设为 null 可省略项目参数，只核对手填目标。

同一底层公司按各基金持有比例合并。未披露、市场或份额不匹配、未折算的部分不补值。缺持仓金额或净值日期时，权重仅覆盖可核对的持仓，组合总值和整体冲击留空。总表和分账户结果是同一批资产的两种视图，不能相加。家庭目标只计明确指定且到期可用的账户和独立资金池。示例压力下账面减少 440 元，教育金缺口为 280 元。假设到期后每月可追加 100 元，需要 3 个月补足。结果只描述长期假设的敏感性。

## 复现和退出

运行 `node --test test/financial-protection.test.mjs` 可自动创建临时项目，走完草稿、确认、授权、查询、撤权及负例。候选版本见对应 PR 的提交。停止使用独立命令即可退出。保单草稿可取消，已确认的内容用新修订更正。试算不修改持仓或家庭账本，不接入真实模型、外部服务或交易渠道。

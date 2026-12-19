# 离线核对研究判断和收益

在仓库根目录用 CI 对应的 Node 和锁定依赖运行。示例全部虚构。CLI 仅读本机 JSON，输出到标准输出，含原始依据。请在私有目录保存输入和结果，仅引用获准使用的观点。

```sh
node fixtures/replay/example.mjs frozen > frozen.json
node fixtures/replay/example.mjs judgments | node src/evaluation/replay-cli.mts judgments - frozen.json
node fixtures/replay/example.mjs revision | node src/evaluation/replay-cli.mts revision -
node fixtures/replay/example.mjs correction | node src/evaluation/replay-cli.mts revision -
node fixtures/replay/example.mjs execution | node src/evaluation/replay-cli.mts execution -
```

## 到期判断

用示例生成器查看完整输入。时间为 UTC 整秒。每题使用同一份信息截止时间、基准值、份额、统计口径和锁定时间。判断下一期是否严格超过基准，相等归入 not-above。每个方法版本使用单独的 key。模型配置和提示词用不可变的版本引用。按实际记录时间排序，同秒按输入顺序，首次有效判断或弃答锁定。更正和撤回用新 ID 追加并以 replaces 指向旧记录，保留首次结果。未能证明时间的记录只进入 history。

到锁定时间把当时的原始文档独立留存，尚未发布的数据留空。到期后在副本上更新 asOf、补入 disclosure 和追加记录。传入独立快照会检查判据、版本、分组、历史前缀和倒填时间。单文件模式只回放所给记录。离线工具无法认证提供者的时间戳或防止两份文件同时被改写。

每个期限分别查看 groups 和 pairs。coverage 是可评数除以该期限全部题数。人工和 Agent 分别可评 3 和 4 题，共同可评 Q1、Q2。按题号在 rows 查原报告、判据和披露。规则组 10 题中 6 题成立，80% 的预测平均高估 20 个百分点。high 是数值概率高组的含等号下限。文字等级单列。小样本仅作核对，分母为零时输出 null。此处不评报告写作质量。

## 复算

revision 输入保留原始价格和实际可知时间。raw 使用单位因子，现金按事件前每份计，拆分后份数乘 ratio。total-return 使用原价乘含息因子，禁止另加事件。每份 10 元跌至 9.8 元，分红 0.2 元，价格收益约 −2%，含息收益 0%。correction 比较同一区间的两版因子，difference 为新版减旧版。忽略税费和现金再投资。

execution 由调用方按市场规则列全观察时点，逐点提供交易资格，不推断涨跌幅。planned 必须在日历中。公布当刻不能成交，录入后才可观察。skip 跳过首个受阻机会，defer 顺延至结束前，终点固定。未列分红视为没有现金分配。费用和滑点均为相对初始本金的一次性全程基点假设。样本价格收益 10%，含息收益 12%，扣除 30 基点和同期基准 5% 后净超额为 6.7%。所有收益用小数表示。该教学样本不模拟撮合、流动性或真实订单。

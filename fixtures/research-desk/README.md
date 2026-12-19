# 离线核对基金研究

在仓库根目录使用 Node 26.15.1 和锁定依赖。示例均为合成数据，执行器不接入模型、交易或外部服务。输出可能包含原文，请放在私有目录。

## 先看两期报告和资料分歧

```sh
node fixtures/research-desk/demo.mjs compare > comparison.html
node fixtures/research-desk/demo.mjs sources
node fixtures/research-desk/demo.mjs review
```

在浏览器打开 comparison.html，点两侧链接回到各自的原报告行。示例从 0.20% 变为 0.15%，差额为 −5 个基点。每份文档保存版本、截止日、份额、指标、单位、统计口径、原文和行号。结构化规则不同或缺失时，结论留待人工核对。

资料回执依次演示超时且备用受限、改用备用、超差暂停、全部过期和容差边界。场内收盘价按未复权每份报价比对，容差是同单位的绝对差。保存 JSON 即可离线重看。授权来自宿主或显式指定的公开提供方别名。不得将用户标识、密钥或连接信息当作别名。

反证核查默认关闭。示例明确启用两名离线核查者，分别只读材料副本。核查完成后按原文、份额、适用日期和更正关系列出取舍。报价冲突与材料不足都保留待核对。超时后的消耗未知，调用方须保留预留额。该演示只验证流程，尚未评估多模型的语义质量。

## 预览和恢复

```sh
node fixtures/research-desk/demo.mjs preview
node fixtures/research-desk/demo.mjs plan
```

preview 展示持仓、自选和点名的四项合并结果。plan 单独展示三项恢复示例。检查 plan 中的清单、方法、预算和授权后，将下方 DIGEST 替换为该计划的 digest。每个批次使用新的私有目录，原计划、派发和回执都在其中。进度写入标准错误，完整结果写入标准输出。

```sh
node fixtures/research-desk/demo.mjs run ./private-batch DIGEST
node fixtures/research-desk/demo.mjs read ./private-batch
node fixtures/research-desk/demo.mjs resume ./private-batch DIGEST
```

首次完成 2/3，B 的来源超时。恢复仅重试 B，累计费用由 6 变为 10 个示例费用单位。给 read 追加上次的 progress.cursor 可查看增量。跨批或过期游标返回 reset。未知结果保留预算并暂停完整组合判断，联系原执行方对账后再决定下一步。取消后原批次不再派发。

## 自备输入

```sh
node src/research-project/desk-cli.mts compare previous.json current.json > comparison.html
node src/research-project/desk-cli.mts preview plan.json
node src/research-project/desk-cli.mts sources receipt.json exchange archive
```

输入结构见 demo.mjs 导出的 reports、plan 和 samples。只传一份报告表示首次研究。CLI 仅打开本人明确选择的本机文件，宿主集成需在 compareReports 的 authorize 中检查两侧当前权限。sources 的两个参数分别指定主、备用的获准提供方，传 - 禁用该侧。

用 edits 按 instrument 和 share 指定 deep、check 或 skip。超出限制时调整清单或预算并再次确认。宿主调用 runBatch 时传入确认摘要、可信目录、实时授权检查和遵守 maxPerCall 上限的执行器。批次费用使用一致的整数单位，未知估算填 null。执行器返回绑定结果和证据的完成回执、明确失败回执或未知状态。未完成的派发不会自动重发。目录使用本地文件系统硬链接原子发布，仅用于受信任的单用户环境，不接收网络请求指定的路径。

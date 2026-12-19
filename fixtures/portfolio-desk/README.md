# 本地持仓核对与复盘

在仓库根目录用项目要求的 Node 版本运行。以下演示仅使用合成数据。

## 目标试算

运行 `node fixtures/portfolio-desk/demo.mjs` 可查看固定在 2026-04-01 的试算。将输出中的 input 对象另存为仅本人可读的 JSON，更新估值日期和假设后执行 `node src/portfolio-ledger/target-cli.mts /绝对路径/假设.json`。该命令按运行时日期核对新鲜度，不连接账本。

金额单位为分，权重单位为基点（100 基点为 1 个百分点）。10 万元中股票从 18% 试算到 23%，目标差 5,000 元，超出 20% 上限 3,000 元。现金目标 15,000 元，距底线还差 5,000 元。各用途最低额在同一类别中相加，现金底线涵盖指定用途，取两者较大值。每项金额独立四舍五入，roundingCents 是分项之和减整组目标金额。目标合计不等于 10,000 时不自动调整。资料不全或估值超过七天时查看 gaps，此时计算金额保留为空。

## 更正同日单个账户

先用原持仓 CLI 的 history 选择历史版本。请求文件须用绝对路径、权限 0600，放在工作区外。示意内容如下，source 要换成完整的版本号。

```json
{"accountId":"synthetic-a","source":"portfolio:<64位摘要>","reason":"恢复误删的一行"}
```

```sh
node src/portfolio-ledger/private-cli.mts preview-restore "$STORE" "$REQUEST"
node src/portfolio-ledger/private-cli.mts confirm-restore "$STORE" "$APPROVAL"
```

STORE 指向原本机用户的独立账本目录。预览对照同日最新版。未提供 cash 分类时现金未知。取消时丢弃预览即可。核对完毕后，在原请求副本中加入 confirm 为 true 和 preview 为返回的摘要，保存到 APPROVAL。若返回 stale，须重新核对 current。成功后保留历史并追加更正版本，其他账户和更新的日期不变。

## 登录工作台

仅工作台宿主可操作授权文件。宿主应核对目标用户、项目目录和项目 UUID 的绑定，确保项目的父目录受保护。每次授权包含该账本全部已确认历史，最多 128 KiB、有效期 24 小时。不要授权混有他人数据的账本。Web 服务与授权命令须使用同一本机用户。

```sh
node src/portfolio-ledger/private-cli.mts grant-read "$STORE" "$PROJECT_DIR" "$PROJECT_UUID" "$IDENTITIES"
node src/portfolio-ledger/private-cli.mts revoke-read "$STORE" "$PROJECT_DIR" "$PROJECT_UUID"
```

可省略末尾的 IDENTITIES。此文件为私有 JSON 数组，例如 `[{"market":"CN-OTC","code":"000001","share":"A"}]`。无唯一映射时持仓单列为未合并。授权在项目父目录生成 portfolio-UUID.json。新确认或更正后需重新授权。撤权后下一次读取即拒绝，已打开的结果应及时关闭。

在输入框问“上个月末我有哪些基金？”（按上海时间），多账户可问“全部账户 2030-01-31 持仓”或“账户 synthetic-a 对比 2030-01-31 和 2030-02-28 持仓”。按不晚于请求日期的最新确认快照回答，展示实际日期。仅支持这些明确的查询模式，请勿在普通模型对话中粘贴私密明细。

“自选与复盘”可独立使用。自选按登录项目持久保存，不触发研究任务。运行 `node fixtures/portfolio-desk/demo.mjs board "$PROJECT_UUID"` 可查看两期合成看板的 JSON 格式。仅在隔离测试项目中将输出以 0600 保存到项目父目录的 review-UUID.json。正式数据由可信宿主按当前报告权限提供，allowed 列出仍可访问的看板、报告和规则版本。撤权时同步移除对应授权或删除文件。历史条目引用固定版本，新资料放在当期 arrivals，不能覆盖原文或回填旧期。工作台每次打开和切换日期均重读授权，不主动获取外部资料。

# 用自己的数据做 Fundlix 研究

有两种本地入口。只想核对数据，运行第一条命令。想让模型检索数据、计算和生成报告，使用第二条命令连接已有的 JSONL 模型驱动。两条命令都能在 `npm ci --omit=optional` 后运行。

```sh
npm run --silent data:bridge -- packages/data-bridge/example.json fund.unit-nav 2028-02-29
npm run --silent agent -- --task '核对样例中的单位净值、日期和来源' --data-config examples/data-bridge/local.json
```

第一条直接输出合成净值 1.2345。第二条向 stdout 写入一行 `model-input`，等待外部模型从 stdin 返回下一步。没有内置 API Key，也不会替你开通模型服务。该入口使用 Fundlix Runtime 的工具校验、调用记录和预算。当前桌面工作区的旧 Wind 设置保持兼容。

## 用 JSONL 模型驱动

每次收到模型输入后只提交一行。下面是一次交互中四个不同回合的示意。将第二、三行的 HANDLE 替换为本次检索返回的句柄，最后一行由模型根据实际结果生成。

```jsonl
{"kind":"calls","calls":[{"id":"find","name":"search_data","arguments":{"text":"NAV"}}]}
{"kind":"calls","calls":[{"id":"detail","name":"describe_data","arguments":{"handle":"HANDLE"}}]}
{"kind":"calls","calls":[{"id":"nav","name":"query_data","arguments":{"handle":"HANDLE","on":"2028-02-29"}}]}
{"kind":"final","text":"合成样例的单位净值为 1.2345，观察日为 2028-02-29，来源为 synthetic:unit-nav。"}
```

成功查询后，最终结果的 `dataReport` 指向可离线打开的 HTML，同目录的 `data-evidence.json` 记录本次运行和原始数值。只读文本不会生成数值回执。HTML 中的模型文字仅支持有限的表格和加粗语法。图表独立使用当前运行已确认的查询结果，缺失日期断线，零值保留。

- `search_data` 的空字符串列出目录。每页 8 条，用 `next` 作为下次 `offset`。来源不可用时查看 `unavailable`。
- `query_data` 读取 `on` 当日。传入 `from` 时最多覆盖 31 个自然日。可选的 `knownBy` 限定披露截止日，披露时间未知或过晚时不返回数字。
- `read_data` 使用之前的 `receipt` 和下一页偏移量。只有当前运行已经提交的结果可以读取。
- `calculate_data` 接收一个 `receipt`，按十进制精确计算末日减首日。任一端缺失时结果为 incomplete。
- `compare_data` 接收 `left` 和 `right` 两份回执。标的、指标、单位、币种、口径、截止日和日期序列必须一致。返回冲突明细或同源提示。身份标记是提供者声明，调用方仍需核实提供者和许可。

## 配置自己的来源

复制 [本地配置](../examples/data-bridge/local.json)，再复制 [数据样例](../packages/data-bridge/example.json) 并调整相对于配置文件的路径。配置和本地 JSON 各限 128 KiB。同一连接的每个指标绑定一个标的。金额和其他十进制数用字符串表示。更换数据文件或目录后，新任务重新发现能力。运行中修改配置会撤销本次访问。

只使用自己审查过的配置。连接的 `enabled` 允许读取，顶层 `allowModel` 另行允许把结果交给外部驱动。禁用连接不会打开。每个任务默认最多读取 31 个日期，`maxReads` 可设为 1 到 366，失败也占用预算。此计数限制读取量，不能验证第三方账单。外部连接需要 `allowExternal: true` 和操作者声明的 `cost: "free"`。请先确认合同及额度。MCP 还需 `allowProcess: true`，会以当前用户权限启动指定程序。不要把第三方提供的配置直接作为可信配置运行。

| 连接 | 使用方式 |
| --- | --- |
| local | 直接读取自有序列，不安装官方包 |
| official | 读取带 query 和 observations 的官方格式文件，需默认安装中的 SDK |
| wind | 配置 query 中的 windCode、beginDate、endDate，宿主读取 WIND_API_KEY。仅单标的沪深未复权收盘价，最多 31 天，不自动切源 |
| http | 配置固定 GET 地址、参数和字段映射，见[连接器说明](data-connectors.md) |
| mcp | 使用下面的动态目录，或为普通 MCP 指定单个工具和字段映射。仅需文本时设置 textOnly、tool 和固定 request，内容不可参与数值计算 |

## 不预先填写指标名的 MCP 接入

下例使用独立构建的 Fundlix Data 仓库。先在该仓库运行 `npm ci --ignore-scripts && npm run build`，再替换下面的绝对路径。默认安装的旧版 SDK 不包含这个命令。

```json
{
  "allowModel": true,
  "maxReads": 8,
  "connections": {
    "reference": {
      "enabled": true,
      "type": "mcp",
      "discover": true,
      "allowProcess": true,
      "allowExternal": true,
      "cost": "free",
      "command": "node",
      "args": ["/absolute/path/to/fundlix-data/dist/mcp-cli.mjs"]
    }
  }
}
```

默认只提供离线样例。需要公开利率时，审查授权后把 `--public-sofr` 追加到 args，仅该数据集会请求纽约联储。查询日期是生效日，不能据此推断披露日。

第三方也可以实现相同约定。通过 `list_data` 返回分页的 `items`、`nextCursor`，每个项目有 id 和 series。各序列说明 metric、title、subject、revision、unit、currency、basis 和 query 模板。Bridge 向 `query_data` 传入 dataset 和填好 on 的 query，检查返回的 status、observation、标的与口径。仅显式启用并符合这些字段的连接可进入数值路径。目录每次打开任务时刷新，单次任务使用固定快照。

## 可选分析方法

配置的 `skills` 数组可以包含 `{"id":"flow","text":"先核对缺失日期"}`。可信操作者阅读内容后，可用 `printf %s '先核对缺失日期' | shasum -a 256` 获取摘要，并在本次启动追加 `--data-skill flow:摘要`。未批准或内容变化时不会提供该方法。启用后仅增加读取说明的工具，不执行脚本，也不会增加可访问的数据源。

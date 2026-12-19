## Context

Fundlix main 818687c pins Data 1.0.0. Data main 6adbcbd ships 1.1.0. Use its public readFund sample as an independent compatibility check. No direct SDK dependency in Bridge.

## Goals / Non-Goals

Deliver the independently installable boundary first. A local file can supply dated scalar observations without executing plugins. Live providers, charts and agent tool admission are later stages of the plan below.

## Decisions

Start with one capability per series and a shared date query schema. The host passes trusted providers explicitly. Each discovery snapshot binds a connection, revision and metric to an opaque handle. Replace the entire snapshot on refresh and invalidate old handles. Keep declared provenance separate from host receipts.

## Risks / Trade-offs

A series cannot encode arbitrary tables. Add shapes through versioned contracts. Labels and source claims are untrusted, never a grant to run code. The CLI reads only an explicit regular file up to 128 KiB. Roll back by removing the optional command and package. Existing paths remain available.


五项产品决策已确认。以下接口名称、目录和交付顺序为实施建议。设计基于 Fundlix 主线 `818687c` 和 Fundlix Data 主线 `6adbcbd`，尚未实施。

### 产品边界

1. Fundlix Data 独立维护 SDK、CLI 和 MCP Server，其他应用可单独使用。
2. Data Bridge 由 Fundlix 仓库维护，能独立导出。第三方可以只用 Bridge，不加载 Agent Runtime、GUI 或官方数据包。
3. 指标开放注册，数据形态保持稳定。新指标可发现、可查询、可引用。涉及计算、跨源比较或专用展示时，消费者必须能验证相关语义。
4. 常规安装默认包含 Fundlix Data。用户也能完全不用它，单独接入本地文件、公司 API 或外部 MCP。安装不代表授权联网、付费或向模型发送数据。
5. 提供者可附带指标说明和可选分析 Skill。用户单独启用 Skill，数据连接不会自动安装或运行代码，也不会改变工具权限。

### 仓库和依赖

建议在 Fundlix 仓库内设置一个可独立构建、打包和导入的模块 `packages/data-bridge`。公共类型和 JSON Schema 作为其 `./contract` 子路径导出，允许非 TypeScript 实现直接遵循协议。首期无需另建仓库或单独发布契约包。先用独立 tarball 验证导出，是否公开发布 Bridge 到 npm 可后定。

```text
Fundlix 默认发行入口 ── 组合 ── 核心 + Bridge + 官方适配器 + @fundlix/data
Fundlix 精简发行入口 ── 组合 ── 核心 + Bridge + 用户配置
第三方应用          ── 导入 ── Bridge + 任意兼容提供者
```

官方 SDK 的导入只出现在官方适配器及默认组合入口。核心和 Bridge 不从官方包导入运行时代码或类型。精简安装的依赖树中不出现官方包。仅增加子路径导出或运行时禁用开关无法满足精简安装要求。Fundlix Data 也无需安装 Fundlix，双方用版本化契约和共享测试样例核对兼容性。

配置只启用自有来源时，默认安装也不能探测、调用或回退到官方服务。内置 SDK 和官方 MCP 是同一数据服务的两种入口，注册时去重，不能算作两个独立来源。

### 一次查询如何完成

以“比较过去一个月 ETF 净流入和收盘价”为例。

1. 宿主根据配置和权限加载连接器。Bridge 从自建 API 发现资金流，从 Wind 发现收盘价。能力目录按连接、权限和版本隔离，支持启动发现、手动刷新和服务变更通知。
2. Agent 通过 `search_data` 检索需求，通过 `describe_data` 读取入参、口径、覆盖范围、费用和限制。工具菜单只需提供通用的数据入口。目录搜索应允许自由文本和分页浏览，不能要求模型先知道指标枚举。
3. Agent 通过 `query_data` 使用宿主签发的能力引用。引用绑定连接、能力 ID 和契约版本。调用前重新检查授权、预算和参数。能力改变时要求重新发现，权限撤销立即生效。用户指定的来源不可静默替换。
4. Bridge 校验返回结构、单位、标的、日期和来源，宿主将结果保存为 ResultRef 并签发本次运行的证据回执。大结果可用 `read_data` 分页读取。提供者不能自行签发可信回执。
5. 两组数据按标的和交易日对齐，列出缺失区间和有效样本数，再由计算工具计算相关性。报告保留两个来源、估算口径及观察区间。缺少资金流时只报告可确认的行情，不推断资金流。

### 最小公共契约

| 对象 | 必要信息及约束 |
| --- | --- |
| 能力描述 | 提供者内唯一 ID、版本、名称、说明、输入和输出 Schema、数据形态、指标定义、覆盖范围、访问要求。描述只作为数据读取 |
| 请求 | 能力引用、经校验的参数、可选信息截止时间、分页。凭据、超时、取消、费用上限由宿主管理 |
| 结果 | 形态、字段类型、指标定义、适用的单位和币种、标的及确认状态、观测时间、披露时间、原始出处、质量标记。未知信息显式保留 |
| 运行记录 | 实际连接、上游来源、能力版本、查询时间、脱敏参数、结果引用、校验结论。回放读取原记录，不能拿最新数据替代 |
| 异常 | 区分未配置、无权限、限流、超时、缺失、部分结果、冲突、版本不兼容和契约错误。缺值不补零 |

首批支持标量、时间序列、表格和通用结构化结果。事件、文档、矩阵可以按首个消费场景扩展。普通 MCP 缺少金融语义时只允许阅读并引用原始返回，不能直接作为已验证数值。外部字段映射由用户或适配器明确提供。

同名指标不会自动取得可比资格。多个来源要核对标的及份额、指标定义、币种、单位、复权方式、时区和时间口径。历史研究还要核对披露时间与数据版本。缺少必要条件时说明限制。场内收盘价不能代替单位净值。新指标可用已有通用形态展示，专用定价算法和新交互图形另行扩展。

### 迁移顺序和验收

| 阶段 | 交付 | 通过条件 |
| --- | --- | --- |
| 1 | 仓内 Bridge、独立导出、通用工具、本地文件提供者 | 空项目只安装 Bridge 包即可查询。精简版 Fundlix 不装官方包也能从本地文件生成带出处的图表和回答 |
| 2 | 官方 SDK 适配器、默认安装、SEC 和 Wind 兼容入口 | 现有 CLI 和历史回执仍可用。研究菜单、意图、预算、进度、图表和报告通过通用能力消费数据。保留 Wind 单代码、沪深后缀、31 天、停牌缺失和身份确认限制 |
| 3 | 通用 MCP 接入、官方 MCP Server、HTTP 字段映射 | 独立 Python MCP 能接入 Fundlix。其他 MCP 客户端也能单独发现和查询 Fundlix Data |
| 4 | 动态扩展、来源策略、可选 Skill | 冻结 Fundlix 与 Bridge 后，仅更新提供者即可发现并使用未知指标。未授权 Skill 不执行，来源冲突、权限撤销和服务离线可明确识别 |

### 决定能否宣称解耦的实验

锁定 Fundlix 和 Bridge 构建产物及提示词，记录摘要。用独立提供者新增一个测试前未出现在代码、配置或提示词中的时间序列指标。只刷新目录，让用户用自然语言提问。检查发现、调用、实际取值、图表、回答和来源回查，再移除官方来源复跑。核对前后构建摘要、依赖树和调用记录，确认没有重新构建、添加路由或调用隐藏的官方后备来源。

分别记录离线契约测试、真实 Agent 选用能力、真实供应商数据核对和客户端展示。离线通过不能替代真实来源验收。

相关路线图：[数据产品 #481](https://github.com/hpoenixf/fundlix/issues/481) · [Wind 兼容 #488](https://github.com/hpoenixf/fundlix/issues/488) · [来源证据 #314](https://github.com/hpoenixf/fundlix/issues/314)。

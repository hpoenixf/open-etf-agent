<p align="center"><a href="README.md">English</a> | <strong>简体中文</strong></p>

# Open ETF Agent

<p align="center">
  <a href="https://github.com/hpoenixf/open-etf-agent/actions/workflows/verify.yml?query=branch%3Amain"><img src="https://github.com/hpoenixf/open-etf-agent/actions/workflows/verify.yml/badge.svg?branch=main" alt="Verify (main)" height="20" /></a>
  <a href="https://github.com/hpoenixf/open-etf-agent/releases/latest"><img src="https://img.shields.io/github/v/release/hpoenixf/open-etf-agent?label=release" alt="Latest release" height="20" /></a>
  <a href="https://github.com/hpoenixf/open-etf-agent/blob/main/LICENSE"><img src="https://img.shields.io/github/license/hpoenixf/open-etf-agent" alt="MIT license" height="20" /></a>
  <br />
  <a href="https://github.com/hpoenixf/open-etf-agent/blob/main/package.json"><img src="https://img.shields.io/badge/TypeScript-ESM-3178C6?logo=typescript&amp;logoColor=white" alt="TypeScript ESM" height="20" /></a>
  <a href="https://github.com/hpoenixf/open-etf-agent/blob/main/package.json"><img src="https://img.shields.io/badge/Node.js-%3E%3D26.8.1%20%3C27-339933?logo=nodedotjs&amp;logoColor=white" alt="Node.js 26.8.1 to 26.x" height="20" /></a>
  <a href="https://github.com/hpoenixf/open-etf-agent/stargazers"><img src="https://img.shields.io/github/stars/hpoenixf/open-etf-agent?style=flat" alt="GitHub stars" height="20" /></a>
</p>

**Open ETF Agent 是一套可自部署的 ETF 与基金投研工作台，也提供独立的 Agent CLI，用来运行和检视 Agent 任务。** 按你的目标选一条路，两条路共用同一套代码。

| 先选一条 | 第一步 | 你会看到什么 |
| --- | --- | --- |
| **[Agent CLI](#quickstart)** | `npm run agent` | 无需模型密钥，跑文档比较，查看报告、证据和执行轨迹。 |
| **[试用投研工作台](#try-workspace)** | `npm run workspace` 或本地 Compose | 需要 PostgreSQL，不需要模型密钥。用浏览器体验对话、研究进度、报告和来源。 |

只想做一次计算？直接用 [ETF 对比](engineering/acceptance/ishares-etf-comparison/README.md)、[财报复算](docs/financial-report.md)或[持仓账本](docs/portfolio-ledger.md)，不用先开工作台。

[架构教学系列](https://hpoenixf.com/eff-agent-article/open-etf-agent) · [最新正式发布](https://github.com/hpoenixf/open-etf-agent/releases/latest)

**实际产物预览。** 这是 CLI 用合成财报生成的 HTML 报告截图。报告里的证据链接可以打开包内原始 PDF 页。[复现这份报告](docs/financial-report.md#先跑完整用户路径)。

![财报复算报告截图，展示跨期营收表、PDF 溯源链接和营收图](docs/assets/financial-report-demo.png)

本地工作台不会默认调用真实模型、开放公网或发邮件。托管环境的配置、私有数据和上线进度不随仓库提供。

自行部署：[PostgreSQL](docs/hosted-project-postgres.md) · [访客服务](docs/guest-mode.md)。

[发版与模块快照](#versions) · [架构职责](#architecture) · [适用与安全边界](#scope) · [完整资料](#documentation) · [反馈与参与](#反馈与参与) · [微信公众号](#wechat-public-account)

<!-- module-map:start -->
<a id="module-map"></a>
## 现在有哪些模块，做到哪了？

[![六层地图：输入、身份上下文、决策运行、工具、交付、界面；每层列出公开模块与限制](docs/assets/module-map.zh-CN.svg)](docs/assets/module-map.zh-CN.svg)

[交互模块图：逐卡打开文章](https://hpoenixf.com/eff-agent-article/open-etf-agent#module-map) · [打开原尺寸模块矩阵（可放大）](docs/assets/module-map.zh-CN.svg) · [逐模块文字与源码索引](docs/module-status.zh-CN.md)

GitHub 将 SVG 当作一张图片，不能在缩略图里逐卡点击；下表每个模块名直接打开对应文章。

| 职责层 | 模块与能力 → 对应文章 |
| --- | --- |
| L1 任务输入与触发 | [CLI](https://hpoenixf.com/eff-agent-article/articles/agent-in-15-minutes) · [Research Project](https://hpoenixf.com/eff-agent-article/articles/open-etf-agent-research-project-workshop) · [Research Materials](https://hpoenixf.com/eff-agent-article/articles/agent-research-assets-identity-version-lifecycle) · [Schedule](https://hpoenixf.com/eff-agent-article/articles/agent-autonomous-scheduled-research) · [Daily Research Watch](https://hpoenixf.com/eff-agent-article/articles/agent-autonomous-scheduled-research) |
| L2 身份、会话与上下文 | [Session](https://hpoenixf.com/eff-agent-article/articles/agent-task-session-run-worker-schedule) · [Conversation](https://hpoenixf.com/eff-agent-article/articles/agent-conversation-admission-task-continuation) · [Temporal](https://hpoenixf.com/eff-agent-article/articles/agent-temporal-semantics-market-calendar) · [Context](https://hpoenixf.com/eff-agent-article/articles/agent-context-governance-actions) · [Compaction](https://hpoenixf.com/eff-agent-article/articles/agent-main-run-context-compaction) · [Memory](https://hpoenixf.com/eff-agent-article/articles/026-agent-memory-forget-durable-effects) · [Human Interaction](https://hpoenixf.com/eff-agent-article/articles/agent-durable-human-interaction-response-adoption) · [Specialist Profile](https://hpoenixf.com/eff-agent-article/articles/agent-custom-expert-from-prompt-to-recovery) · [Skill](https://hpoenixf.com/eff-agent-article/articles/agent-skill-from-markdown-to-callable-research) |
| L3 Agent 决策与运行 | [Worker](https://hpoenixf.com/eff-agent-article/articles/open-etf-agent-v010-system-design) · [Admission](https://hpoenixf.com/eff-agent-article/articles/agent-provider-admission-capacity-lease) · [Gateway](https://hpoenixf.com/eff-agent-article/articles/agent-provider-architecture-and-admission) · [Runtime](https://hpoenixf.com/eff-agent-article/articles/etf-agent-model-harness-research-loop) · [Hooks](https://hpoenixf.com/eff-agent-article/articles/agent-multi-ecosystem-hook-execution) · [Run Control](https://hpoenixf.com/eff-agent-article/articles/agent-veto-authority-and-run-termination) · [Main → Child](https://hpoenixf.com/eff-agent-article/articles/agent-subagent-context-specialization) · [Child Lifecycle](https://hpoenixf.com/eff-agent-article/articles/agent-subagent-context-specialization) · [Action Confirmation](https://hpoenixf.com/eff-agent-article/articles/agent-durable-human-interaction-response-adoption) |
| L4 工具与领域能力 | [Tool Host](https://hpoenixf.com/eff-agent-article/articles/agent-tool-lifecycle-and-model-input) · [MCP](https://hpoenixf.com/eff-agent-article/articles/mcp-host-from-discovery-to-consumption) · [Trusted Plugin](https://hpoenixf.com/eff-agent-article/articles/020-agent-extension-host-smartphone) · [Web Acquisition](https://hpoenixf.com/eff-agent-article/articles/021-agent-web-research-from-search-to-deep-reading) · [PDF](https://hpoenixf.com/eff-agent-article/articles/024-agent-pdf-from-text-to-evidence) · [Result / ResultRef](https://hpoenixf.com/eff-agent-article/articles/tool-results-outside-model-context) · [Retrieval](https://hpoenixf.com/eff-agent-article/articles/agent-knowledge-retrieval-end-to-end) · [Knowledge](https://hpoenixf.com/eff-agent-article/articles/agent-knowledge-retrieval-end-to-end) · [Calculation](https://hpoenixf.com/eff-agent-article/articles/open-etf-agent-v010-system-design) · [Child Results](https://hpoenixf.com/eff-agent-article/articles/agent-subagent-contribution-evidence) |
| L5 结果发布与交付 | [Main → Report](https://hpoenixf.com/eff-agent-article/articles/open-etf-agent-v01-first-readable-report) · [Report](https://hpoenixf.com/eff-agent-article/articles/open-etf-agent-v01-first-readable-report) · [Financial Report](https://hpoenixf.com/eff-agent-article/articles/open-etf-agent-v01-first-readable-report) · [Artifact / Revision](https://hpoenixf.com/eff-agent-article/articles/agent-artifact-version-access-sharing) · [Publication](https://hpoenixf.com/eff-agent-article/articles/019-agent-answer-publication) · [Report Review](https://hpoenixf.com/eff-agent-article/articles/open-etf-agent-report-review-workshop) |
| L6 用户界面 | [Loopback Reader](https://hpoenixf.com/eff-agent-article/articles/open-etf-agent-v010-system-design) · [Local Research GUI](https://hpoenixf.com/eff-agent-article/articles/agent-conversation-admission-task-continuation) · [Account Site](https://hpoenixf.com/eff-agent-article/articles/open-etf-agent-v010-system-design) · [CLI Delivery Eval](https://hpoenixf.com/eff-agent-article/articles/open-etf-agent-v01-first-readable-report) · [Portable Report Bundle](https://hpoenixf.com/eff-agent-article/articles/open-etf-agent-v01-first-readable-report) · [ETF Snapshot Compare](https://hpoenixf.com/eff-agent-article/articles/open-etf-agent-v01-first-readable-report) · [Skill Author Preflight](https://hpoenixf.com/eff-agent-article/articles/agent-skill-from-markdown-to-callable-research) · [Self-host Recovery](https://hpoenixf.com/eff-agent-article/articles/open-etf-agent-v010-system-design) · [Guest Session](https://hpoenixf.com/eff-agent-article/articles/agent-account-identity-private-scope) · [Owner Portfolio](https://hpoenixf.com/eff-agent-article/articles/agent-account-identity-private-scope) |

**当前地图: v1.3.12** · [模块、源码与证据](docs/module-status.zh-CN.md) · [六层文章原文](https://github.com/hpoenixf/eff-agent-article/blob/249f0b866f9446f33b57f186fbc6d35b5d82c119/articles/open-etf-agent-v010-system-design.md)

文章关联是阅读导航，不等于实现全文能力或覆盖资格。图中是公开实现范围，不是全功能完成率。真实模型验证只覆盖[各版记录](docs/verification/README.md)中的指定路径；金融语义、生产与浏览器体验不因此获得认证。
<!-- module-map:end -->

<a id="reading"></a>
## 从问题进入，而不是从版本号开始

<details>
<summary>按问题选阅读与练手路径</summary>

| 你想做什么 | 先读 / 先运行 |
| --- | --- |
| 看懂 Agent 的一次工作 | [十五分钟入门](https://hpoenixf.com/eff-agent-article/articles/agent-in-15-minutes) → [运行身份全景](https://hpoenixf.com/eff-agent-article/articles/agent-task-session-run-worker-schedule) |
| 用自己的资料做研究 | [研究项目练手篇](https://hpoenixf.com/eff-agent-article/articles/open-etf-agent-research-project-workshop) → [项目 CLI](docs/research-project.zh-CN.md) |
| 查证、分工，再复核报告 | [报告复核练手篇](https://hpoenixf.com/eff-agent-article/articles/open-etf-agent-report-review-workshop) → [专家配置](docs/v027-specialist-profiles.zh-CN.md) · [报告复核](docs/report-review.zh-CN.md) |
| 核对文章到底实现了什么 | [固定版本覆盖记录](docs/articles-and-code.zh-CN.md) · [全部文章](https://hpoenixf.com/eff-agent-article/open-etf-agent) |

文章讲解的系统可能比公开模块更完整；覆盖记录是固定版本的历史资格，不是最新 main 的能力总表。

</details>

**近期更新的阅读素材**

<!-- Recent reading source: hpoenixf/eff-agent-article@403512e162447baf9c05012dcfe02630da830d51 README.md; Chinese-source Git history order, translated editions are not separate entries. -->
[定时研究：会话结束后继续](https://github.com/hpoenixf/eff-agent-article/blob/403512e162447baf9c05012dcfe02630da830d51/articles/agent-autonomous-scheduled-research.md) · [Agent 回答不见了，先别点重跑](https://github.com/hpoenixf/eff-agent-article/blob/403512e162447baf9c05012dcfe02630da830d51/articles/open-etf-agent-missing-answer-replay-workshop.md) · [从两份财报到一张能复算的图](https://github.com/hpoenixf/eff-agent-article/blob/403512e162447baf9c05012dcfe02630da830d51/articles/open-etf-agent-recompute-financial-chart-workshop.md)

<a id="quickstart"></a>
## 快速运行 · Quickstart

需要 **Node.js 26.8.1 至 26.x** 和 npm。安装依赖后，示例可离线运行，不需要模型密钥。[可复现发布构建](scripts/deploy/build-open-release.sh)和可选的[固定代理网络配置](src/web/platform-profile.mts)单独要求 **26.11.1**；若该配置报 `WEB_PLATFORM_RUNTIME_UNQUALIFIED`，请为该进程使用 26.11.1。

```sh
# main 是持续演进的开发分支；复现固定版本时使用对应 Release tag
git clone https://github.com/hpoenixf/open-etf-agent.git
cd open-etf-agent

npm ci --ignore-scripts --no-audit --no-fund
npm run build
npm run agent -- --case document-compare
```

如果要修改仓库，可另跑 `npm run typecheck` 和 `npm test`。构建检查并复制原生 ESM 与示例资料。默认比较保留四题完整分母；每次 Run 在 `runs/` 下产生独立目录，包含 `report.md`、`manifest.json` 和 `run.jsonl`。CLI 输出实际运行目录；观察某次运行可使用 `node src/cli.mjs --observe runs/<run-id>`，将占位符换成实际 ID。

[另有 7 个机制示例 →](docs/module-guide.zh-CN.md#继续体验另外七类示例)

**运行后看什么？** 打开 CLI 输出目录里的 `report.md`，再用 `manifest.json` 和观察命令追到来源与执行记录。报告是否可读、任务是否完成、结论是否正确是三个不同问题。

**准备接入真实模型？** 不要给演示命令加 `--live`。使用[研究项目入口](docs/research-project.zh-CN.md)，先完成零模型资料导入与提交，再配置自己已授权的提供方和预算；[报告复核入口](docs/report-review.zh-CN.md)也区分 fixture 生命周期与真实模型判断。


[离线测评：用 CLI 验证正文交付、比较基线](docs/evaluation-cli.md)

用 `npm run agent -- --list` 查看通用案例。例如 `npm run agent -- --case skill-mcp` 会运行一次离线 MCP 工具交互。此入口不启动 GUI，也不提供持仓、日报或账号管理命令。

**不限定示例题。** 用 `npm run --silent agent -- --task "你的问题"` 运行自选问题。CLI 每轮输出模型输入，从标准输入接收模型提议；Runtime 仍负责校验、调工具和结束任务。加 `--fixture-mcp` 可使用本地 MCP 读取工具。此命令本身不连接付费模型。[协议与可运行示例](docs/agent-cli.md)。

**Agent CLI 如何随版本更新？** 默认任务保持短小；产品能力升级时，对应的可公开机制会加入[进阶练习](docs/module-guide.zh-CN.md)，列清命令、预期结果和对应版本。需要账号、数据库或真实模型的能力，另标前置条件，不当成默认任务已覆盖。

<a id="try-workspace"></a>
## 试用投研工作台

完成上面的安装后，先[准备独立 PostgreSQL 库和低权限账号](docs/local-gui.md#start)，再运行：

```sh
npm run workspace
```

打开终端打印的本机地址，选一份自带的合成资料提问。你可以查看研究进度、打开报告，再从证据回到原文。离线试用不会调用真实模型、发邮件或开放公网。想研究真实资料，下一步是[配置本机真实模型与可选工具](docs/local-gui-live.md)；这不是共享的线上试用站，也不会载入托管环境的个人数据。

在本机显式启用 [PDF 资料绑定模式](docs/local-gui-live.md#preview-and-freeze-project-materials) 后，可以先预览并冻结一份已登记的 PDF 和一份 UTF-8 文本或 CSV，再确认提交研究。默认工作台、访客和托管入口不启用。

**本机没有 PostgreSQL？** 在源码目录里，用 Docker Engine 28 及以上版本和支持 `--wait` 的 Compose v2 启动一份独立试用环境：

```sh
docker compose up --build --wait
```

打开 [http://127.0.0.1:19876](http://127.0.0.1:19876)。Compose 自带 PostgreSQL，不对外开放数据库端口，也不读取已有数据库、模型密钥或邮件设置。用 `docker compose down` 停止并保留试用数据；确认不再需要时，用 `docker compose down --volumes` 一并删除这套试用数据。

`npm run gui` 是同一入口的旧名称，也需要 PostgreSQL；源码目录中的 `npm run demo` 不变。

<a id="versions"></a>
<a id="最近三个模块"></a>
## 最近版本与开发状态

**最近三个 GitHub 正式发布**

- **[v1.3.12](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.3.12) · Runtime 与早晚报诊断。** 日志不写原始工具输入或异常原文；可区分报告与邮件状态，不改派发逻辑。 [范围与验收](https://github.com/hpoenixf/open-etf-agent/blob/v1.3.12/docs/handoffs/v1.3.12-run-diagnostics.md)
- **[v1.3.11](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.3.11) · Owner 对话时间线（只读）。** 已登录的用户可在自己的工作台跨会话翻看普通对话，打开原回答时不会发起新请求。 [范围与验收](https://github.com/hpoenixf/open-etf-agent/blob/v1.3.11/docs/handoffs/v1.3.11-owner-timeline.md)
- **[v1.3.10](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.3.10) · 报告工具职责收拢。** 保存与回读逻辑归到同一个报告工具模块；权限、产物和恢复行为不变。 [范围与验收](https://github.com/hpoenixf/open-etf-agent/blob/v1.3.10/docs/handoffs/v1.3.10-report-tool-ownership.md)

上述发布指 GitHub 开源项目；托管预发和正式环境单独升级。

[最新正式发布](https://github.com/hpoenixf/open-etf-agent/releases/latest) · [完整发布历史](https://github.com/hpoenixf/open-etf-agent/releases) · [各版验证范围](docs/verification/README.zh-CN.md) · [版本谱系](versions.json) · [固定版本与命令](docs/module-guide.zh-CN.md#versions)

<details>
<summary>历史版本</summary>

**[v1.3.9](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.3.9) · 已保存研究：区分读取故障和原件缺失。** 底层暂时读不到时，不再把已保存报告误报成不存在；路径相近的接口不受影响。 [范围与验收](https://github.com/hpoenixf/open-etf-agent/blob/v1.3.9/docs/handoffs/v1.3.9-saved-research-read-errors.md)

**[v1.3.8](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.3.8) · 早晚报副本独立投递.** 主投递明确未发出时，已授权的副本仍可独立发送原简报一次。主投递结果未知时暂不发送。 [范围与验收](https://github.com/hpoenixf/open-etf-agent/blob/v1.3.8/docs/handoffs/v1.3.8-independent-brief-copy.md)

**[v1.3.7](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.3.7) · 原始证据核对与研究跟进.** 核对两份已留存的原文，冲突未核实就保留双方。项目负责人可在 PostgreSQL 中确认、更新和撤销与原报告证据关联的跟进项，并分页查看。 [范围与验收](https://github.com/hpoenixf/open-etf-agent/blob/v1.3.7/docs/handoffs/v1.3.7-research-evidence-follow-ups.md)

**[v1.3.6](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.3.6) · 原报告离线核验与恢复.** 显式审核后，导出一份确定报告，在新工作区离线核验、读回原文和合格证据。 [范围与验收](https://github.com/hpoenixf/open-etf-agent/blob/v1.3.6/docs/handoffs/v1.3.6-exact-report-recovery.md)

**[v1.3.5](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.3.5) · 研究成果只读回看.** 已登录的 Owner 工作台可按标题筛选已交付报告，从固定链接打开原报告和引用。 [范围与验收](https://github.com/hpoenixf/open-etf-agent/blob/v1.3.5/docs/handoffs/v1.3.5-read-only-saved-research.md)

**[v1.3.4](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.3.4) · 投研资料预览与冻结.** 在显式启用的本地工作台先核对并冻结 PDF 与文本/CSV，再单独确认发起投研。 [范围与验收](https://github.com/hpoenixf/open-etf-agent/blob/v1.3.4/docs/handoffs/v1.3.4-workspace-material-preflight.md)

**[v1.3.3](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.3.3) · 验收诊断脱敏.** PDF 和 Daily Watch 验收可区分未派发和结果未知，不记录正文、账号或密钥。 [范围与验收](https://github.com/hpoenixf/open-etf-agent/blob/v1.3.3/docs/handoffs/v1.3.3-sanitized-acceptance-diagnostics.md)

**[v1.3.2](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.3.2) · 普通对话可显式选首跳.** 可选 OpenAI Responses 优先，不依赖故障切换；结果未知仍不重发。 [范围与验收](https://github.com/hpoenixf/open-etf-agent/blob/v1.3.2/docs/handoffs/v1.3.2-explicit-owner-chat-route.md)

**[v1.3.1](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.3.1) · 早晚报独立取证.** 独立配置新闻窗口，不改发报时间和收件人；呈现可核对的原文链接，保留原始报告回读。 [范围与验收](https://github.com/hpoenixf/open-etf-agent/blob/v1.3.1/docs/handoffs/v1.3.1-independent-daily-briefs.md)

**[v1.3.0](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.3.0) · 三个核心职责收口。** Session 保留落库权，Runtime 复核原历史，Tool Host 只核验证据、不凭拒绝证明执行。 [范围与验收](https://github.com/hpoenixf/open-etf-agent/blob/v1.3.0/docs/handoffs/v1.3.0-core-owner-boundaries.md)

**[v1.2.10](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.2.10) · 报告归属与受保护回读.** 报告模块负责核对原件、清单及原回执；Tool Host 保留授权和拒绝重放的判断。 [范围与验收](https://github.com/hpoenixf/open-etf-agent/blob/v1.2.10/docs/handoffs/v1.2.10-report-owner-readback.md)

**[v1.2.9](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.2.9) · Runtime 与 Session 的发布边界。** 结果未确定就不发布；确认丢失只读原回执，不重跑。 [范围与验收](https://github.com/hpoenixf/open-etf-agent/blob/v1.2.9/docs/handoffs/v1.2.9-publication-ownership.md)

**[v1.2.8](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.2.8) · 日报 Worker 回退与记忆召回容错。** 回退后保留原报告，同日不重跑、不重投；记忆观测异常不影响普通对话。 [范围与验收](https://github.com/hpoenixf/open-etf-agent/blob/v1.2.8/docs/handoffs/v1.2.8-daily-worker-rollback.md)

**[v1.2.7](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.2.7) · 经授权的工作台记忆召回。** 托管方显式接入后，所有者的新对话可在复核授权后引用相关记忆。[范围与验收](https://github.com/hpoenixf/open-etf-agent/blob/v1.2.7/docs/handoffs/v1.2.7-owner-memory-recall.md)

**[v1.2.6](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.2.6) · 日报执行替换与 Runtime 认领边界。** 保持现有入口，日报可经明确配置换用有界执行循环。 [范围与验收](https://github.com/hpoenixf/open-etf-agent/blob/v1.2.6/docs/handoffs/v1.2.6-daily-harness-governance.md)

**[v1.2.5](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.2.5) · 运行时契约与工作台构建产物。** 运行时采用明确契约，旧内部别名退场；工作台从构建目录加载浏览器脚本。 [范围与验收](https://github.com/hpoenixf/open-etf-agent/blob/v1.2.5/docs/handoffs/v1.2.5-runtime-boundaries.md)

**[v1.2.4](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.2.4) · 工作台和调度统一走 PostgreSQL。** 不再回退 SQLite；纯 Agent CLI 不需要数据库，Compose 可在本机用合成材料试用。 [范围与验收](https://github.com/hpoenixf/open-etf-agent/blob/v1.2.4/docs/handoffs/v1.2.4-postgres-workspace.md)

**[v1.2.3](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.2.3) · 日报任务归属与 TypeScript 目录治理。** Schedule 管理日报任务的定义和指纹，TypeScript 实现按职责归位。Agent CLI 和投研工作台的启动命令不变。[范围与验收](https://github.com/hpoenixf/open-etf-agent/blob/v1.2.3/docs/handoffs/v1.2.3-daily-watch-boundary.md)

**[v1.2.2](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.2.2) · 运行进度恢复与 MCP 重连。** 工作台和会话 CLI 断线后可读回原任务；MCP 重连只刷新受影响的连接，不重发结果未知的调用。[范围与验收](https://github.com/hpoenixf/open-etf-agent/blob/v1.2.2/docs/handoffs/v1.2.2-run-recovery.md)

**[v1.2.1](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.2.1) · 补强 TypeScript 检查与依赖维护。** 恢复 TypeScript 实现的未使用声明检查，并升级共用的 cross-spawn 依赖。[范围与验收](https://github.com/hpoenixf/open-etf-agent/blob/v1.2.1/docs/handoffs/v1.2.1-typescript-checks.md)

**[v1.2.0](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.2.0) · 工作台取证与恢复。** 本地文字 PDF 可按页溯源；近期对话参考和首页推荐均为可选。PostgreSQL 早晚报恢复不会重发已接受或结果未知的投递。本次不升级托管环境。 [范围与验收](https://github.com/hpoenixf/open-etf-agent/blob/v1.2.0/docs/handoffs/v1.2.0-workspace-governance.md)

**[v1.1.17](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.1.17) · 严格 TypeScript 与原生异步 PostgreSQL。** 生产实现迁移到严格 TypeScript，支持范围内的核心持久化不再走同步 PostgreSQL 桥。 [范围与验收](https://github.com/hpoenixf/open-etf-agent/blob/v1.1.17/docs/handoffs/v1.1.17-typescript-postgres.md)

**[v1.1.16](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.1.16) · 研究工具与结果引用类型化。** 为研究工具、输出契约和已保存的结果引用增加 TypeScript 检查。 [范围与验收](https://github.com/hpoenixf/open-etf-agent/blob/v1.1.16/docs/handoffs/v1.1.16-typed-research-contracts.md)

**[v1.1.15](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.1.15) · 工作台渲染和图片导出 TypeScript 化。** Markdown、回答图片导出和品牌标识三个模块改用 TypeScript 编写，浏览器入口仍是 JavaScript，离线产物不变。 [范围与验收](https://github.com/hpoenixf/open-etf-agent/blob/v1.1.15/docs/handoffs/v1.1.15-workspace-browser-typescript.md)

**[v1.1.14](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.1.14) · 解包后可直接启动。** `npm run agent` 和 `npm run workspace` 都可直接运行，无需源码目录或模型密钥。 [范围与验收](https://github.com/hpoenixf/open-etf-agent/blob/v1.1.14/docs/handoffs/v1.1.14-deployment-entrypoints.md)

**[v1.1.13](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.1.13) · 默认 Owner 会话使用原生异步 PostgreSQL。** 支持范围内的发布、澄清、取消和回读走异步事务；其他兼容路径仍保留同步桥。 [范围与验收](https://github.com/hpoenixf/open-etf-agent/blob/v1.1.13/docs/handoffs/v1.1.13-native-owner-postgres.md)

**[v1.1.12](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.1.12) · 运行时上下文与恢复 TypeScript 化。** 上下文投影、压缩检查点、工作笔记和恢复证据纳入严格类型检查。保留原有存储格式，不重放结果未知的模型调用。 [范围与验收](https://github.com/hpoenixf/open-etf-agent/blob/v1.1.12/docs/handoffs/v1.1.12-runtime-typescript.md)

**[v1.1.11](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.1.11) · 运行恢复契约 TypeScript 化。** 检查点日志和取消结果纳入严格类型检查，保留已有检查点格式。恢复时不重放结果未知的模型调用，也不重复扣账。 [范围与验收](https://github.com/hpoenixf/open-etf-agent/blob/v1.1.11/docs/handoffs/v1.1.11-recovery-contracts.md)

**[v1.1.10](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.1.10) · 长对话分页。** 每次加载 50 条，向上翻页不丢阅读位置，旧链接可直达原消息。续问只读取当前会话内的有限历史。PostgreSQL 不额外创建本地 SQLite 索引，也无需迁移库表。本次只发布开源代码，不启用跨会话上下文，不升级托管环境。[范围与验收](https://github.com/hpoenixf/open-etf-agent/blob/v1.1.10/docs/handoffs/v1.1.10-conversation-paging.md)

**[v1.1.9](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.1.9) · 运行终态回执与运行控制类型化。** 启用 PostgreSQL 原生终态写入时，回执丢失后只回读已提交结果，不重复写入。运行控制迁至严格 TypeScript，默认 PostgreSQL 同步桥仍保留。 [范围与验收](https://github.com/hpoenixf/open-etf-agent/blob/v1.1.9/docs/handoffs/v1.1.9-run-finalization.md)

**[v1.1.8](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.1.8) · PostgreSQL 回读与核心契约 TypeScript 化。** 部分回读和暂停态写入改走 PostgreSQL 原生路径；工具宿主与计算契约纳入 TypeScript 检查，同步桥仍保留。[范围与验收](https://github.com/hpoenixf/open-etf-agent/blob/v1.1.8/docs/handoffs/v1.1.8-core-boundaries.md)

**[v1.1.7](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.1.7) · 独立 Agent CLI。** 用 `npm run agent` 体验运行循环、工具与本地 MCP，或用 `npm run workspace` 打开投研工作台。[范围与验收](https://github.com/hpoenixf/open-etf-agent/blob/v1.1.7/docs/handoffs/v1.1.7-agent-cli.md)

**[v1.1.6](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.1.6) · 记忆与定时任务管理。** 逐条新增、编辑、启停和删除记忆；在独立页面管理定时任务。[范围与验收](docs/handoffs/v1.1.6-owner-workspace.md)

**[v1.1.5](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.1.5) · 本地投研工作流。** 在 CLI 使用项目内研究模板、回读已保存结果和运行离线持仓情景。[范围与验收](docs/handoffs/v1.1.5-local-research-workflow.md)

**[v1.1.4](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.1.4) · Runtime 与 Session 治理。** 拆分运行准入和执行，并将检查点校验与序列化分离。

**[v1.1.3](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.1.3) · 核心契约类型化与更快上手。** 配置、会话、运行时和研究的部分契约启用严格 TypeScript 检查；Ubuntu 与 macOS 无密钥上手路径通过验证。[迁移范围](docs/handoffs/v1.1.3-typescript-scope.md)

**[v1.1.2](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.1.2) · PostgreSQL 并发与恢复。** 准入写入改用异步事务；派发持锁时，其他会话仍可读历史。

**[v1.1.1](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.1.1) · 独立日报进程。** 早晚报可与 Web 分进程运行，重启 Web 不必重启日报进程。

**[v1.1.0](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.1.0) · 可复算的 ETF 对比。** 用两份已保存的发行人网页生成对比与来源回执，不补造持仓和收益。

**[v1.0.27](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.0.27) · 可确认、可恢复的定时研究。** 先预览并确认，再执行；执行后可回查原回答和来源对话。[CLI/API 指南](docs/schedule-delivery.md) · [定时研究实战](https://hpoenixf.com/eff-agent-article/articles/agent-autonomous-scheduled-research)

**[v1.0.26](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.0.26) · 本地持仓账本。** 确认持仓快照，比较不同日期的持仓并做穿透分析。[用法](docs/portfolio-ledger.md)

**[v1.0.25](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.0.25) · 可复算财报。** 从已归档原文复算指标，保留来源页和计算口径。[用法](docs/financial-report.md)

**[v1.0.24](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.0.24) · 长研究分段交付与恢复。** 正文、证据和图表一起提交；可从中断处续跑，不重发结果未知的请求。需要按项目启用。[使用说明](docs/research-recovery.md)

**[v1.0.23](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.0.23) · 模型调用诊断。** 区分未发出、供应商明确拒绝、结果未知。新增的自动回退试验默认关闭。[设计与范围](docs/provider-failover-design.md)

**[v1.0.22](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.0.22) · CLI 离线测评回放。** 不用调用模型，就能对比已保存的正文、图表、引用和工具结果。[CLI 用法](docs/evaluation-cli.md)

**[v1.0.21](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.0.21) · 网页与 PDF 取证。** 区分已读原文、部分读取和仅有链接。某条证据回读失败，不影响查看已保存的回答。

**[v1.0.20](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.0.20) · 本地知识库版本管理。** 支持导入、更新和删除本地资料，PDF 搜索结果可以定位到原文件页。

**[v1.0.15](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.0.15) · 定时任务管理接口。** 统一查看一次性任务、每日追踪和摘要设置，并确认一次性任务草稿。[接口范围和验证](docs/verification/v115-release-candidate.md)。

**[v1.0.14](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.0.14) · 本地持仓配置与穿透。** 用自备 JSON 查看配置权重及估值日期；可选成分披露文件，不上传个人持仓，也不调用模型。[用法与验证](docs/verification/v114-release-candidate.md)

**[v1.0.13](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.0.13) · ETF 快照计算和离线报告。** 从已校验的 JSON/CSV 输入生成可复算的独立 HTML；JSON 默认输出不变。会话读取复用同一请求的历史结果。[范围与验证](docs/verification/v113-release-candidate.md)

**[v1.0.12](https://github.com/hpoenixf/open-etf-agent/releases/tag/v1.0.12) · 金融图表事件和双轴。** 时间序列图可在事件真实日期标注有证据的事件，不补造观测值；不同单位的序列可用独立纵轴。 [范围与验证](docs/verification/v112-release-candidate.md)

**[v0.70.0 · 自部署故障诊断](https://github.com/hpoenixf/open-etf-agent/commit/7b7e3a586c8bae962359654247680a2fe3db3e54).** 分别检查依赖、运行版本、配置、目录权限与本地服务。 [范围与验证](docs/verification/v070-self-host-diagnostics.zh-CN.md)

**[v0.69.0 · Skill 开发与预检](https://github.com/hpoenixf/open-etf-agent/commit/1e9f4d300b6dbef5df5ea2262891020acb4bb193).** 校验、预览 Skill，并运行合成测试样例。 [范围与验证](docs/verification/v069-skill-author-preflight.zh-CN.md)

**[v0.68.0 · ETF 快照对比与复算](https://github.com/hpoenixf/open-etf-agent/commit/0d46ab558e64328cc860319e8bc2b995ae5ea4e8).** 用本地快照复算费率差、持仓与行业重叠以及同口径收益。 [范围与验证](docs/verification/v068-etf-snapshot-comparison.zh-CN.md)

**[v0.67.0 · 离线研究交付包](https://github.com/hpoenixf/open-etf-agent/commit/3e3fa36832f721957c811f111f87d1b50d2918f7).** 导出已发布报告，保留公开引用定位，断网核验全部文件。 [范围与验证](docs/verification/v067-offline-report-bundle.zh-CN.md)

**[v0.51.0 · CLI 离线交付测评](https://github.com/hpoenixf/open-etf-agent/commit/599c512e5220a7d474ad1a021faa87897157ff36).** 四个合成用例核对正文和来源 HTTP 回读，并逐题关联本地 Runtime 时间线。不调用模型、不改 GUI。 [范围与验证](docs/verification/v051-offline-delivery-evaluation.zh-CN.md)

**[v0.50.0 · 每日研究与完整定时邮件](https://github.com/hpoenixf/open-etf-agent/releases/tag/v0.50.0).** 每日追踪按北京时间划分新闻窗口。Owner 可单独确认完整每日摘要或逐条发送早晚报告，邮件不会重复发起研究。邮件默认关闭。 [范围与验证](docs/verification/v050-daily-brief-and-complete-email.md)

**[v0.49.0 · 研究运行时可靠性](https://github.com/hpoenixf/open-etf-agent/releases/tag/v0.49.0).** 深度研究可维护本轮工作需求。经证实的本地 URL 拒绝和已结算的可选网页超时，不必抹掉已经取得的研究材料；URL 许可规则保持不变。工作台观测为可选，默认关闭。 [范围与验证](docs/verification/v049-research-runtime-reliability.md)

**[v0.48.0 · 回看已保存回答的已读网页](https://github.com/hpoenixf/open-etf-agent/releases/tag/v0.48.0)。** 打开已保存回答旁的「已读网页」，可回看本轮实际读取的原文链接和已核验的留存摘录。缺失或无法核验的来源不展示，已保存正文不变。隔离预发验证了刷新后的回读，未重新发起模型请求。 [范围与验证](docs/verification/v048-verified-web-sources.md)

**[v0.46.1 · 紧凑研究工作台](https://github.com/hpoenixf/open-etf-agent/releases/tag/v0.46.1)。** 输入固定在底部，会话与来源分别折叠，每日追踪默认收成胶囊，停止研究移到发送位置。预发检查覆盖桌面和窄视口，本版未重跑付费十题。 [范围与验证](docs/verification/v0461-compact-workbench.zh-CN.md)

**[v0.46.0 · 深度研究证据进度](https://github.com/hpoenixf/open-etf-agent/releases/tag/v0.46.0)。** 深度研究会区分读到原文、检查后未取得可读来源，以及正文已保存并可读回。隔离预发的十个固定任务均完成，正文均原样读回；浏览器验证覆盖一轮显式深度研究。这不代表结论已独立核验，托管正式环境也未变更。 [范围与验证](docs/verification/v046-deep-evidence-milestones.md) · [PR #26](https://github.com/hpoenixf/open-etf-agent/pull/26)

**[v0.45.0 · 研究模式与紧凑输入区](https://github.com/hpoenixf/open-etf-agent/releases/tag/v0.45.0)。** 在同一个输入区选择自动、标准或深度模式，也可点「选工具」指定金融图表 Skill。思考强度独立设置，仅对明确启用的 OpenCode Go GLM-5.3-Flash 路线提供预览；使用默认项不发送覆盖值。隔离预发固定十题运行交付与历史回读均为 10/10，按更严格的发布条件为 9/10。未部署托管正式环境。 [范围与验证](docs/verification/v045-research-intent.md)

**[v0.44.0 · 研究工作台界面](https://github.com/hpoenixf/open-etf-agent/releases/tag/v0.44.0)。** 历史报告以 Markdown 显示，金融图表 Skill 只呈现同一轮研究中经过核验的数据，缺值不填补。默认本地启动仍离线；隔离预发通过桌面和窄视口检查，未验收浏览器 PDF 或真机手机，未部署托管正式环境。[范围与验证](docs/verification/v044-gui-candidate.md)

**[v0.43.0 · 隔离账户工作台](https://github.com/hpoenixf/open-etf-agent/releases/tag/v0.43.0)。** 按需启用受邀账户登录，每个账户使用独立项目，原默认离线工作台不变。正式安装器已通过隔离验收，公网 TLS 和真实数据迁移未验收。[设置与范围](docs/verification/v043-account-site.md)

**[v0.42.0 · 每日研究与可选的持有人摘要](https://github.com/hpoenixf/open-etf-agent/releases/tag/v0.42.0).** 同一问题续用上一份已核实的回答，修改问题后重建基线。邮件需另行启用，未完成外部投递验收。[使用说明](docs/local-gui-daily-watch.md) · [运行验收](docs/verification/v042-runtime-qualification.md)

**[v0.41.0 · 持有人研究工作台](https://github.com/hpoenixf/open-etf-agent/releases/tag/v0.41.0).** 支持同会话有限追问、查看实际研究进度，以及可选公开检索及 Wind 基金日收盘价。默认仍是离线演练。已实现按轮附带文字 PDF，但浏览器 PDF 验收延期。[持有人用法](docs/local-gui-live.md) · [范围与验证](docs/verification/v041-release-candidate.md)

**[v0.39.0 · 本地研究界面预览](https://github.com/hpoenixf/open-etf-agent/releases/tag/v0.39.0)。** 用 `npm run gui -- --project ./test-output/local-gui` 打开浏览器工作台。界面使用内置的两份 ETF 模拟资料，会话、报告和引用保存在本机。[启动方式和适用范围](docs/local-gui.md) · [验收证据](docs/verification/v039-release.md)

**[v0.38.0 · Wind 基金日收盘价](https://github.com/hpoenixf/open-etf-agent/releases/tag/v0.38.0):** 显式查询一只场内基金的未复权日收盘价。默认研究流程不接入 Wind。 [用法](docs/wind-fund-mcp.zh-CN.md) · [证据与边界](docs/verification/v038-release.md).

**[v0.37.0 · Main 上下文压缩](https://github.com/hpoenixf/open-etf-agent/releases/tag/v0.37.0)：** 按完整 Gateway 请求判断压缩；无缩减不重复摘要，最后一个模型调用留给交付。[用法](docs/project-context.zh-CN.md) · [证据与边界](docs/verification/v037-release.md).

**[v0.36.1 维护修复](https://github.com/hpoenixf/open-etf-agent/releases/tag/v0.36.1)。** Main 上下文压缩会把含有结构化项目记忆的已完成工具调用组排除在新摘要和复用摘要之外。原始结构化数据仍走原有的派发前资格核验。[验证与边界](docs/verification/v0361-maintenance.md)

**[v0.36.0 · 项目记忆生命周期](https://github.com/hpoenixf/open-etf-agent/releases/tag/v0.36.0)：** 项目记忆可显式固定、暂停、恢复与遗忘。任务可限定修订或临时禁用记忆；排队后、派发前重新核对资格。固定合成任务真实验收 10/10。[证据与边界](docs/verification/v036-release.md)。

**[v0.35.0 · 原生 PDF 表格证据](https://github.com/hpoenixf/open-etf-agent/releases/tag/v0.35.0)：** 从可识别的原生 PDF 表格按行列引用确切单元格，并从保存的报告回读原页。歧义版面保留纯文本，不猜单元格。冻结真实验收 10/10。[证据与限制](docs/verification/v035-release.md)。

**[v0.34.0 · A14 上下文投影](https://github.com/hpoenixf/open-etf-agent/releases/tag/v0.34.0)：** 可选窗口策略将符合条件的较旧工具结果投影为引用，仍可按同一引用授权回读原文。原始独立测评保持 9/10；针对 Q09 和投影回读的后续验证不改分母。[用法](docs/context-fitting.md) · [证据与限制](docs/verification/v034-release.md)。

**[v0.33.0 · 资料资产生命周期](https://github.com/hpoenixf/open-etf-agent/releases/tag/v0.33.0)：** A17 提供项目内资料版本、幂等导入、替换、移除与显式恢复；历史任务固定原始来源。真实测评首批 8/10 保留，第二批由执行者复核为 9/10，非独立内容验收；两批共 2 条请求费用未知。[证据与限制](docs/verification/v033-release.md)。

**[v0.32.0 · 本地动态 Knowledge](https://github.com/hpoenixf/open-etf-agent/releases/tag/v0.32.0)：** Knowledge 已支持显式本地 E5 动态查询、原子查询与操作预算，以及不重放不确定操作的持久恢复。固定 DeepSeek 4.1 Flash 批次通过 10/10 运行交付和 10/10 严格原文复核；此前内容 8/10 的批次保留。候选召回、证据充分性和最终回答仍分别评估。[动态 Knowledge 用法](docs/dynamic-knowledge.zh-CN.md) · [资格、消耗与边界](docs/verification/v032-release-readiness.zh-CN.md)。

**[v0.31.0 · 本地知识](https://github.com/hpoenixf/open-etf-agent/releases/tag/v0.31.0)** 提供显式文本导入、BM25 自由查询与原始来源回读。独立冻结的真实模型批次完成 9/10 Runtime 工作流；模型指令与正文质量另评。[证据与边界](docs/verification/v031-release.zh-CN.md)。

</details>

<a id="architecture"></a>
## 架构：沿一条执行链理解

![问题、研究、交付：从合成资料到可回读报告](docs/assets/report-path.zh-CN.svg)

<details>
<summary>文字版执行路径</summary>

```text
问题 → Runtime ⇄ Gateway
          │ Context：下一次有界输入
          ▼
       Tool Host → 读取 / 计算 / 保存
          ├─ ResultStore：原始来源与精确引用
          └─ Artifact / Revision：报告、文件与回执
                   └─ Reader：重新打开实际交付字节
```

</details>

模型提出动作，代码检查授权并执行。Session、Publication 与单 Run Worker 接回同一条链，不另造执行器；原始来源、工作笔记与显式授权的 Memory 保持分离。

[完整 Owner 职责与边界](docs/module-guide.zh-CN.md#architecture) · [设计演进记录](docs/evolution/evidence-index.md)

<a id="scope"></a>
## 适用与安全边界

- **按需选择运行方式：** 默认是本地合成用例。真实投研和自部署组件需另行配置。项目不执行交易，重要结论请与其原始来源核对。
- **按实际资格理解：** `completed` 表示执行完成，模型质量仍未评审。离线测试与 CI 不等于生产、安全、金融语义或 live 恢复认证。
- **授权必须显式：** 可信 Plugin 是有本地进程权限的 JavaScript，不是沙箱。PDF 解析器也不是恶意文件安全沙箱；可提取受支持的原生 PDF 文字和表格，不承诺通用 OCR、任意版式识别或活动内容解析。
- **尊重原身份与副作用：** 未知已派发请求不自动重试，宿主停止不等于用户取消；SQLite fence 不提供通用外部恰好一次保证。[升级前完成或隔离不兼容的活跃 Run](docs/upgrade-guide.md)。

<a id="live-evidence"></a>
**真实验收与演示分开：** 到[验证索引](docs/verification/README.zh-CN.md)查每个固定版本实际验证过的路径。任务完成或固定用例通过，不代表金融结论准确，也不等于生产环境验收。

<a id="live-entry"></a>
**选择正确执行入口：** 演示 CLI 拒绝 `--live`，项目 CLI 可以在显式授权后接入真实提供方；[独立验证 runner](docs/live-validation.md)用于固定输入的验证，不是默认产品入口。不要继承别人的密钥、数据或费用授权。

<a id="documentation"></a>
## 完整资料入口

- [全部模块命令与版本历史](docs/module-guide.zh-CN.md)
- [完整验证证据索引](docs/verification/README.zh-CN.md)
- [文章与代码对应关系](docs/articles-and-code.zh-CN.md)

<a id="roadmap"></a>
[完整路线](docs/plan/v1-to-v2.zh-CN.md)用于查看规划；已经交付的能力以[发版与模块快照](#versions)为准。

<p align="center">
  <a href="https://hub.xerj.org/contributors/hpoenixf"><img src="https://hub.xerj.org/contributors/hpoenixf/badge.svg" alt="XERJ 贡献者徽章" height="20" /></a><br />
  <small>v0.9 独立 CLI Worker 实现收录于 <a href="https://hub.xerj.org/corpus/hpoenixf--open-etf-agent">XERJ Corpus Hub</a>。</small>
</p>

## 作者

**作者 hpoenixf：10 年开发经验，5 年金融业务系统研发经验。** 全栈偏前端，关注 Agent 工程实践，把系统设计、可运行实现与验证证据连接起来。 [个人博客](https://hpoenixf.com/) · [工程文集](https://hpoenixf.com/eff-agent-article/)

<a id="wechat-public-account"></a>
### 微信公众号 · 小飞的 AI 投研工坊

扫码关注，在微信里继续阅读 Agent 工程实践。手机端可保存二维码，再在微信中识别。

<a href="docs/assets/wechat-public-account.jpg"><img src="docs/assets/wechat-public-account.jpg" alt="小飞的 AI 投研工坊微信公众号关注二维码，点击查看原图" width="180" height="180" /></a>

## 许可证

项目原创代码与随附原创文档采用 [MIT](LICENSE)，Copyright © 2026 Huang Pengfei。第三方依赖、随附 Evidence Kit 及其 NOTICE 保留原许可证与归属；本许可不覆盖项目之外的私有源码、书稿或外部内容。`private: true` 仅防止意外发布 npm 包，不限制 MIT 授予的使用权。

### 反馈与参与

[仓库目录与校验约定](CONTRIBUTING.md)。

参见[仓库维护验收要求](docs/verification/README.zh-CN.md#repository-maintenance)。

欢迎通过 [Issues](https://github.com/hpoenixf/open-etf-agent/issues) 提交问题或讨论。可复现问题请附**阶段/提交、Node 版本、最小步骤、预期与实际结果**；请勿提交密钥、私人资料、数据库、真实持仓或未经清理的原始日志。改进建议优先说明它解决的具体问题，以及如何验证。


<details>
<summary>旧章节精确入口（展开）</summary>

## 旧章节精确入口

保留旧书签；以下每项直接进入指南中的对应章节。

<a id="在这里可以看到什么"></a>
[在这里可以看到什么](docs/module-guide.zh-CN.md#在这里可以看到什么)

<a id="v013--一个持久普通回复"></a>
[v0.13 · 一个持久普通回复](docs/module-guide.zh-CN.md#v013--一个持久普通回复)

<a id="v012--固定任务时间"></a>
[v0.12 · 固定任务时间](docs/module-guide.zh-CN.md#v012--固定任务时间)

<a id="v011一个本地-pdf一张物理页保留原始字节"></a>
[v0.11：一个本地 PDF，一张物理页，保留原始字节](docs/module-guide.zh-CN.md#v011一个本地-pdf一张物理页保留原始字节)

<a id="v010从原始选区到同一份报告与-csv"></a>
[v0.10：从原始选区到同一份报告与 CSV](docs/module-guide.zh-CN.md#v010从原始选区到同一份报告与-csv)

<a id="v09提交退出后由另一进程继续原-run"></a>
[v0.9：提交退出后，由另一进程继续原 Run](docs/module-guide.zh-CN.md#v09提交退出后由另一进程继续原-run)

<a id="v06阅读下载与实际-http-验证"></a>
[v0.6：阅读、下载与实际 HTTP 验证](docs/module-guide.zh-CN.md#v06阅读下载与实际-http-验证)

<a id="v07可信贡献与同一-run-的恢复"></a>
[v0.7：可信贡献与同一 Run 的恢复](docs/module-guide.zh-CN.md#v07可信贡献与同一-run-的恢复)

<a id="v08一个答案块的提交与回读"></a>
[v0.8：一个答案块的提交与回读](docs/module-guide.zh-CN.md#v08一个答案块的提交与回读)

<a id="版本演进--ten-fixed-snapshots"></a>
[完整版本演进](docs/module-guide.zh-CN.md#versions)

<a id="架构职责--keep-the-boundaries-visible"></a>
[架构职责 · Keep the boundaries visible](docs/module-guide.zh-CN.md#架构职责--keep-the-boundaries-visible)

<a id="验证到哪里声明到哪里"></a>
[验证到哪里，声明到哪里](docs/module-guide.zh-CN.md#验证到哪里声明到哪里)

<a id="真实调用记录16-次-http不是-16-次能力认证"></a>
[真实调用记录：16 次 HTTP，不是 16 次能力认证](docs/module-guide.zh-CN.md#真实调用记录16-次-http不是-16-次能力认证)

<a id="受限-live-入口与演示-cli-明确分开"></a>
[受限 live 入口：与演示 CLI 明确分开](docs/module-guide.zh-CN.md#受限-live-入口与演示-cli-明确分开)

<a id="许可证--license"></a>
[许可证 · License](docs/module-guide.zh-CN.md#许可证--license)

<a id="文章与代码"></a>
[文章与代码](docs/module-guide.zh-CN.md#文章与代码)

<a id="后续路线--planned-not-shipped"></a>
[后续路线 · Planned, not shipped](docs/module-guide.zh-CN.md#后续路线--planned-not-shipped)

<a id="english-at-a-glance"></a>
[历史英文概览](docs/module-guide.zh-CN.md#historical-english-overview)

<a id="english"></a>
[English](docs/module-guide.zh-CN.md#english)

</details>

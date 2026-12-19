<p align="center"><a href="README.md">English</a> | <strong>简体中文</strong></p>

<a id="open-etf-agent"></a>

# Fundlix

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/fundlix-logo-dark.svg" />
    <img src="docs/assets/brand/fundlix-logo.svg" alt="Fundlix" width="246" />
  </picture>
</p>

**Fundlix 是可自部署的财富管理与投资研究工作台。** 查一份资料，沿引用核对原文，再打开当时的报告，不用让模型重做。原名 Open ETF Agent。

**先跑一条研究。** [打开免 Key 的本地工作台](#try-workspace)，或[运行不用数据库的离线 CLI](#quickstart)。想了解背后的设计，可以先读[一条研究是怎么保存和回读的](https://hpoenixf.com/eff-agent-article/articles/open-etf-agent-verify-and-reopen-research)。

<a id="fundlix-ecosystem"></a>
## Fundlix 的三个项目

| 项目 | 能帮你做什么 | 从哪开始 |
| --- | --- | --- |
| **Fundlix** | 跑一条投资研究，沿引用核对来源，回头还能打开同一份原报告。 | [试用工作台](#try-workspace) · [离线 CLI](#quickstart) |
| **[Fundlix Data](https://github.com/hpoenixf/fundlix-data)** | 读取带来源、日期和单位的金融数据，也能对比两个来源。缺数就是缺数，有分歧就保留两边的值。 | [快速开始](https://github.com/hpoenixf/fundlix-data/blob/main/README.zh-CN.md) · [接入数据源](https://github.com/hpoenixf/fundlix-data/blob/main/CONNECT.zh-CN.md) |
| **[Fundlix Eval](https://github.com/hpoenixf/fundlix-eval)** | 按规则检查已保存的原答、对比不同运行结果，不用让 Agent 把题再答一遍。 | [离线示例](https://github.com/hpoenixf/fundlix-eval/blob/main/README.zh-CN.md) · [模型与单双 Agent 实测](https://github.com/hpoenixf/fundlix-eval/blob/main/docs/studies.md) |

**怎么配合：** Data 提供数据，Fundlix 生成研究报告，Eval 检查保存的原答。Data 和 Eval 也可以分别通过 npm 安装。离线示例不需要 Key；真实数据源和可选的模型阅卷要另行配置。

[产品文档与试用](https://hpoenixf.com/fundlix/zh-CN/) · [最新正式版](https://github.com/hpoenixf/fundlix/releases/latest) · [架构与可运行模块](#module-map) · [完整资料](#documentation) · [反馈与参与](#反馈与参与) · [免安装：核对 IVV 费用原表](https://hpoenixf.com/fundlix/zh-CN/try/#ivv-disclosure)

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/fundlix-report-preview.png" />
  <img src="docs/assets/fundlix-report-readback.gif" alt="合成财报的三个步骤：打开报告、核对引用的原始 PDF 页、重新打开原报告" width="900" />
</picture>

<a id="quickstart"></a>
## 快速运行 · Quickstart

离线 CLI 可用 **Node.js 22.23.2 至 22.x**、**24.12.0 至 24.x**（均已在 Linux 验证）或 **26.15.1 至 26.x**，并需要 npm。安装依赖后，示例不需要模型密钥。Node 22 和 24 仅用于离线 CLI。自托管、账号安装等其他路径请使用已修复的 Node 26；[可复现发布构建](scripts/deploy/build-open-release.sh)和可选的[固定代理网络配置](src/web/platform-profile.mts)固定使用 **26.15.1**。

以下是 POSIX shell 示例：

```sh
# main 是持续演进的开发分支；复现固定版本时使用对应 Release tag
git clone https://github.com/hpoenixf/fundlix.git
cd fundlix
npm ci --ignore-scripts --no-audit --no-fund
npm run build
npm run agent -- --case document-compare
```

从当前 `main` 分支安装会带上 Fundlix Data。运行 `npm run data` 可以查看离线 ETF 样例，也可以[接入自己的数据源](docs/fund-data.md)。如果检出的是正式版 `v1.4.2`，请[单独安装 Data](https://github.com/hpoenixf/fundlix-data/blob/main/README.zh-CN.md)。已经有保存的原答？可以[单独安装 Fundlix Eval](https://github.com/hpoenixf/fundlix-eval/blob/main/README.zh-CN.md)评分。

**看一份报告，不只看截图。** 这段演示用的是从合成财报实际生成的 HTML 报告。打开生成的报告后，可以从引用跳到随包 PDF 的原始页。[复现这份财报报告](docs/financial-report.md#先跑完整用户路径)。

<a id="try-workspace"></a>
## 试用投研工作台

源码目录中运行 `docker compose up --build --wait`，打开 [本机工作台](http://127.0.0.1:19876)。需要 Docker Engine 28+ 与支持 `--wait` 的 Compose v2；自带隔离的 PostgreSQL，不公开数据库端口。示例不调用模型、不发邮件、不读取真实账户，也不是共享在线 Demo。

不用 Docker 可先[准备 PostgreSQL](docs/local-gui.md#start)，再运行 `npm run workspace`。研究自己的资料前，[配置已授权的模型和工具](docs/local-gui-live.md)，不要给离线命令加 `--live`。

[另有 7 个机制示例 →](docs/module-guide.zh-CN.md#继续体验另外七类示例)

<a id="reading"></a>
## 从问题进入，而不是从版本号开始

<!-- Recent reading source: hpoenixf/eff-agent-article@403512e162447baf9c05012dcfe02630da830d51 README.md; Chinese-source Git history order, translated editions are not separate entries. -->
[定时研究：会话结束后继续](https://github.com/hpoenixf/eff-agent-article/blob/403512e162447baf9c05012dcfe02630da830d51/articles/agent-autonomous-scheduled-research.md) · [Agent 回答不见了，先别点重跑](https://github.com/hpoenixf/eff-agent-article/blob/403512e162447baf9c05012dcfe02630da830d51/articles/open-etf-agent-missing-answer-replay-workshop.md) · [从两份财报到一张能复算的图](https://github.com/hpoenixf/eff-agent-article/blob/403512e162447baf9c05012dcfe02630da830d51/articles/open-etf-agent-recompute-financial-chart-workshop.md)

<!-- module-map:start -->
<a id="module-map"></a>
## 现在有哪些模块，做到哪了？

**审阅版本: v1.4.2** · [模块、源码与证据](docs/module-status.zh-CN.md) · [交互地图](https://hpoenixf.com/eff-agent-article/open-etf-agent#module-map) · [完整矩阵](docs/assets/module-map.zh-CN.svg) · [六层文章原文](https://github.com/hpoenixf/eff-agent-article/blob/249f0b866f9446f33b57f186fbc6d35b5d82c119/articles/open-etf-agent-v010-system-design.md) · [各版验证](docs/verification/README.md)

六层图展示公开实现范围，并非功能完成率。
<!-- module-map:end -->

<a id="versions"></a>
<a id="最近三个模块"></a>
## 最近版本与开发状态

**最近三个 GitHub 正式发布**

- **[v1.4.2](https://github.com/hpoenixf/fundlix/releases/tag/v1.4.2) · 原答验收与发版核对。** 冻结十题，回读并评分，不重发已完成的问题。[范围和验收](docs/handoffs/v1.4.2-release-preflight.md)
- **[v1.4.1](https://github.com/hpoenixf/fundlix/releases/tag/v1.4.1) · Astra CLI 与离线评测。** 可显式选择 GPT-6.3 Astra 纯文本模式，对保存的原答离线评分。[范围和验收](docs/handoffs/v1.4.1-astra-cli-eval.md)
- **[v1.4.0](https://github.com/hpoenixf/fundlix/releases/tag/v1.4.0) · 研究 CLI 用量诊断与离线评测。** 查看 Responses 实际回报了哪些 token 字段，不改写原答，不把缺失值填零。[使用独立 Eval 离线评分](https://github.com/hpoenixf/fundlix-eval/tree/835f25606173fb33803b2909d09a762d53244f2b)。 [范围与验收](docs/handoffs/v1.4.0-cli-usage-diagnostics.md)

上述发布指 GitHub 开源项目；托管预发和正式环境单独升级。

[最新正式发布](https://github.com/hpoenixf/fundlix/releases/latest) · [完整发布历史](https://github.com/hpoenixf/fundlix/releases) · [各版验证范围](docs/verification/README.zh-CN.md) · [版本谱系](versions.json) · [固定版本与命令](docs/module-guide.zh-CN.md#versions)

[历史版本与原 README 长版（固定提交）](https://github.com/hpoenixf/fundlix/blob/13801118fb18ee856aadeb7d6e488574910f200f/README.zh-CN.md#versions)

<a id="architecture"></a>
## 架构：沿一条执行链理解

请求 → 权限与上下文 → 执行 → 查原始证据 → 保存 → 回读或交付。 [执行路径和练习](docs/module-guide.md).

<a id="scope"></a>
## 适用与安全边界

- **按需选择运行方式：** 默认是本地合成用例。真实投研和自部署组件需另行配置。项目不执行交易，重要结论请与其原始来源核对。
- **按实际资格理解：** `completed` 表示执行完成，模型质量仍未评审。离线测试与 CI 不等于生产、安全、金融语义或 live 恢复认证。
- **授权必须显式：** 可信 Plugin 是有本地进程权限的 JavaScript，不是沙箱。PDF 解析器也不是恶意文件安全沙箱；可提取受支持的原生 PDF 文字和表格，不承诺通用 OCR、任意版式识别或活动内容解析。
- **尊重原身份与副作用：** 未知已派发请求不自动重试，宿主停止不等于用户取消；[升级前完成或隔离不兼容的活跃 Run](docs/upgrade-guide.md)。

<a id="live-evidence"></a>
**真实验收与演示分开：** 到[验证索引](docs/verification/README.zh-CN.md)查每个固定版本实际验证过的路径。任务完成或固定用例通过，不代表金融结论准确，也不等于生产环境验收。

<a id="live-entry"></a>
[离线演示和真实 Research CLI](docs/research-cli-start.md#快速开始)各有入口。真测使用你已获授权的提供方，失败不回落到假数据。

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

1. **新人任务：**先看是否有人认领或已开 PR；单独留言 `/claim`，等确认后再动手。每人同时认领一项。
2. **普通任务：**无需认领，可直接提 PR。沿用 GitHub 编号（`#123` 就是 `FLX-123`）；只做一部分写 `Refs #123`，合入默认分支即可完整解决才写 `Closes #123`。
3. **提交评审：**附验证命令、结果和未测范围。欢迎用 AI 辅助，人和 AI 提交按同一标准审查。

[贡献提醒速查](docs/contributor-checklist.md#checklist-zh) · [仓库目录与校验约定](CONTRIBUTING.md)。

参见[仓库维护验收要求](docs/verification/README.zh-CN.md#repository-maintenance)。

欢迎通过 [Issues](https://github.com/hpoenixf/fundlix/issues) 提交问题或讨论。可复现问题请附**阶段/提交、Node 版本、最小步骤、预期与实际结果**；请勿提交密钥、私人资料、数据库、真实持仓或未经清理的原始日志。改进建议优先说明它解决的具体问题，以及如何验证。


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

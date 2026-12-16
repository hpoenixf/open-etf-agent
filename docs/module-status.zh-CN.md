# 六层模块状态

[English](module-status.md) · [README](../README.zh-CN.md#module-map)

审阅版本: **v1.3.9**. [固定代码基线](https://github.com/hpoenixf/open-etf-agent/tree/b0d42c57d2e50ae090feb96b6bd821cd42794fb7) · [本版验证范围与限制](handoffs/v1.3.9-saved-research-read-errors.md).

实现、离线检查、真实任务、发布和部署是不同事实。下表不是逐模块验收通过清单；模块可参与多层。

## L1 · 任务输入与触发

### CLI · 有界公开实现

接收任务. **离线演示 / 显式提交**.  [十五分钟入门 Agent](https://hpoenixf.com/eff-agent-article/articles/agent-in-15-minutes) (overview) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/cli.mjs) · [范围导读](scheduled-tasks.zh-CN.md)

### Research Project · 有界公开实现

核对原始证据，跟进已确认事项. **本地命令行；跟进项需 PostgreSQL**.  [把自己的资料交给 Agent：从第一份报告到可恢复的研究项目](https://hpoenixf.com/eff-agent-article/articles/open-etf-agent-research-project-workshop) (workshop) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/research-project/project.mts) · [范围导读](scheduled-tasks.zh-CN.md)

### Research Materials · 有界公开实现

预览并冻结本次研究资料. **仅显式启用的本地工作台**.  [一份研究报告，为什么需要先变成「资产」？](https://hpoenixf.com/eff-agent-article/articles/agent-research-assets-identity-version-lifecycle) (module-article) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/research-project/materials.mts) · [范围导读](scheduled-tasks.zh-CN.md)

### Schedule · 有界公开实现

独立日报执行循环与回退. **真实数据库，模拟模型和邮件**.  [Agent 不必一直在线思考：我们怎样让研究在对话结束后按时继续？](https://hpoenixf.com/eff-agent-article/articles/agent-autonomous-scheduled-research) (module-article) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/schedule-delivery/service.mjs) · [范围导读](scheduled-tasks.zh-CN.md)

### Daily Research Watch · 有界公开实现

独立简报窗口与可选副本. **需显式启用副本，仅模拟邮件验收**.  [Agent 不必一直在线思考：我们怎样让研究在对话结束后按时继续？](https://hpoenixf.com/eff-agent-article/articles/agent-autonomous-scheduled-research) (module-article) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/schedule/daily-watch.mts) · [范围导读](scheduled-tasks.zh-CN.md)

## L2 · 身份、会话与上下文

### Session · 有界公开实现

检查点迁移证明. **最终落库权仍归 Session**.  [Agent 运行身份全景：从一次聊天到 Model Turn，系统到底在继续什么？](https://hpoenixf.com/eff-agent-article/articles/agent-task-session-run-worker-schedule) (overview) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/session/checkpoint-transition.mts) · [范围导读](project-context.zh-CN.md)

### Conversation · 有界公开实现

沿同一任务回看进度. **断线不取消，原成果不重做**.  [“接着聊”不等于“接着执行”：Agent 对话接纳与任务接续的设计](https://hpoenixf.com/eff-agent-article/articles/agent-conversation-admission-task-continuation) (module-article) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/conversation/progress.mts) · [范围导读](project-context.zh-CN.md)

### Temporal · 有界公开实现

固定任务时间. **时区锚点；非市场日历**.  [Agent 说“今天”时，到底是哪一天：任务时间、用户时间与市场交易日](https://hpoenixf.com/eff-agent-article/articles/agent-temporal-semantics-market-calendar) (module-article) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/runtime/temporal.mts) · [范围导读](project-context.zh-CN.md)

### Context · 有界公开实现

按需附上 Owner 近期对话参考. **PDF 和定时任务不注入**.  [Agent 上下文治理全景·行动篇：从首轮输入到长期记忆，怎样真正落地](https://hpoenixf.com/eff-agent-article/articles/agent-context-governance-actions) (overview) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/recent-context/dispatch.mts) · [范围导读](project-context.zh-CN.md)

### Compaction · 有界公开实现

上下文压缩与断点类型化. **显式开启；保留原文和最后调用**.  [上下文快满时，为什么不能直接把历史交给模型摘要？](https://hpoenixf.com/eff-agent-article/articles/agent-main-run-context-compaction) (module-article) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/runtime/compaction.mts) · [范围导读](project-context.zh-CN.md)

### Memory · 有界公开实现

固定、暂停、恢复与遗忘. **可限定修订或临时关闭**.  [Agent Memory 的完整生命周期：从记住偏好到安全遗忘](https://hpoenixf.com/eff-agent-article/articles/026-agent-memory-forget-durable-effects) (module-article) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/memory/library.mts) · [范围导读](project-context.zh-CN.md)

### Human Interaction · 有界公开实现

普通澄清：提问、回复、原任务继续. **仅合格的登录研究；非通用审批**.  [Agent 问完用户之后：持久人机交互如何接回原研究](https://hpoenixf.com/eff-agent-article/articles/agent-durable-human-interaction-response-adoption) (module-article) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/human/response.mts) · [范围导读](project-context.zh-CN.md)

### Specialist Profile · 有界公开实现

冻结专家配置. **继承原任务边界**.  [自定义专家，不应该只是一个 Prompt 输入框](https://hpoenixf.com/eff-agent-article/articles/agent-custom-expert-from-prompt-to-recovery) (module-article) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/child/specialist-profiles.mts) · [范围导读](project-context.zh-CN.md)

### Skill · 有界公开实现

明确选择或按意图调用 Skill. **方法说明不扩大工具权**.  [Skill 与普通 Prompt 有什么不同？从按需加载到脚本执行](https://hpoenixf.com/eff-agent-article/articles/agent-skill-from-markdown-to-callable-research) (module-article) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/skills/catalog.mts) · [范围导读](project-context.zh-CN.md)

## L3 · Agent 决策与运行

### Worker · 有界公开实现

租约与原始结果均异步读回. **结果未知时不重放原调用**.  [Agent 深入：从一份报告到持续执行与专家协作](https://hpoenixf.com/eff-agent-article/articles/open-etf-agent-v010-system-design) (open-walkthrough) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/runtime/worker.mts) · [范围导读](child-lifecycle.zh-CN.md)

### Admission · 有界公开实现

持久准入与异步排队. **保留旧事务路径**.  [模型返回了 HTTP 200，为什么下一次请求还得排队？Provider 容量准入的租约与未知占用](https://hpoenixf.com/eff-agent-article/articles/agent-provider-admission-capacity-lease) (module-article) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/admission/owner.mts) · [范围导读](child-lifecycle.zh-CN.md)

### Gateway · 有界公开实现

普通对话首跳可配置. **沿用既有授权，未知不重发**.  [Agent 供应商模块精讲：为什么统一接口之后，还需要共享准入](https://hpoenixf.com/eff-agent-article/articles/agent-provider-architecture-and-admission) (module-article) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/providers/chat.mts) · [范围导读](child-lifecycle.zh-CN.md)

### Runtime · 有界公开实现

按原 Run 复核恢复证据. **回读不能重新派发**.  [投研 Agent 的关键不是多调用工具：从 Model、Harness 到会修正判断的 Loop](https://hpoenixf.com/eff-agent-article/articles/etf-agent-model-harness-research-loop) (overview) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/runtime/recovered-history.mts) · [范围导读](child-lifecycle.zh-CN.md)

### Hooks · 有界公开实现

执行点扩展. **受原控制面约束**.  [从 Claude、Pi 到 Codex：我们如何在自己的 Agent Runtime 中实现多生态 Hook？](https://hpoenixf.com/eff-agent-article/articles/agent-multi-ecosystem-hook-execution) (module-article) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/tools/hooks.mts) · [范围导读](child-lifecycle.zh-CN.md)

### Run Control · 有界公开实现

取消证明与结果类型化. **保留原有导入与权限边界**.  [当每个模块都能说“不”：Agent 的终结权、阶段预算与安全恢复](https://hpoenixf.com/eff-agent-article/articles/agent-veto-authority-and-run-termination) (module-article) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/runtime/run-control.mts) · [范围导读](child-lifecycle.zh-CN.md)

### Main → Child · 有界公开实现

委派、观察与取消. **原 Session 与 Root 预算**. 这是既有 Owner 的调用位置，不另算独立模块。 [Subagent 全景：独立上下文、专业协作与真实成果交接](https://hpoenixf.com/eff-agent-article/articles/agent-subagent-context-specialization) (overview) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/child/execution.mts) · [范围导读](child-lifecycle.zh-CN.md)

### Child Lifecycle · 有界公开实现

独立子执行生命周期. **晚到结果隔离 / 冷恢复**.  [Subagent 全景：独立上下文、专业协作与真实成果交接](https://hpoenixf.com/eff-agent-article/articles/agent-subagent-context-specialization) (overview) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/child/execution.mts) · [范围导读](child-lifecycle.zh-CN.md)

### Action Confirmation · 有界公开实现

先预览，再明确确认执行. **限 CLI 提醒与一次性调度适配**.  [Agent 问完用户之后：持久人机交互如何接回原研究](https://hpoenixf.com/eff-agent-article/articles/agent-durable-human-interaction-response-adoption) (module-article) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/actions/confirmation.mts) · [范围导读](child-lifecycle.zh-CN.md)

## L4 · 工具与领域能力

### Tool Host · 有界公开实现

核对原 Child 拒绝证明. **拒绝证明不执行、不扣账**.  [从工具调用到模型输入：把 Agent 的观测链路接起来](https://hpoenixf.com/eff-agent-article/articles/agent-tool-lifecycle-and-model-input) (module-article) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/tools/child-refusals.mts) · [范围导读](local-knowledge.zh-CN.md)

### MCP · 有界公开实现

失效工具表隔离到单个连接. **新任务复核授权，未知调用不重发**.  [从接上 MCP 到真正用上工具：Agent 的接入链路怎样构建](https://hpoenixf.com/eff-agent-article/articles/mcp-host-from-discovery-to-consumption) (module-article) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/mcp/session.mts) · [范围导读](local-knowledge.zh-CN.md)

### Trusted Plugin · 有界公开实现

受信任本地扩展. **不是 JavaScript 沙箱**.  [Agent 扩展如何接入 Host：插件生命周期与运行时边界](https://hpoenixf.com/eff-agent-article/articles/020-agent-extension-host-smartphone) (module-article) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/tools/plugins.mts) · [范围导读](local-knowledge.zh-CN.md)

### Web Acquisition · 有界公开实现

区分原文已读与仅有链接. **需启用；遵循现有访问规则**.  [从“搜得到”到“读得下去”：我们怎样让 Agent 学会浏览网页](https://hpoenixf.com/eff-agent-article/articles/021-agent-web-research-from-search-to-deep-reading) (module-article) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/web/acquisition.mts) · [范围导读](local-knowledge.zh-CN.md)

### PDF · 有界公开实现

本机按原页提取 PDF 证据. **明确同意，只支持文字层**.  [从能读取到能研究：我们如何把 PDF 阅读升级为可追溯的多模态能力](https://hpoenixf.com/eff-agent-article/articles/024-agent-pdf-from-text-to-evidence) (module-article) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/gui-host/live-config.mts) · [范围导读](local-knowledge.zh-CN.md)

### Result / ResultRef · 有界公开实现

留存原文与精确引用. **来源版本与选择不混同**.  [工具查到的数据，为什么不一定要给大模型看？](https://hpoenixf.com/eff-agent-article/articles/tool-results-outside-model-context) (module-article) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/artifacts/result-store.mts) · [范围导读](local-knowledge.zh-CN.md)

### Retrieval · 有界公开实现

查找并回读来源. **检索命中 ≠ 已取得原文**.  [RAG 全链路：从文档入库到可引用回答](https://hpoenixf.com/eff-agent-article/articles/agent-knowledge-retrieval-end-to-end) (overview) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/memory/retrieval.mts) · [范围导读](local-knowledge.zh-CN.md)

### Knowledge · 有界公开实现

本地资料版本与原文页回读. **本地索引，不依赖共享向量服务**.  [RAG 全链路：从文档入库到可引用回答](https://hpoenixf.com/eff-agent-article/articles/agent-knowledge-retrieval-end-to-end) (module-article) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/knowledge/current.mts) · [范围导读](local-knowledge.zh-CN.md)

### Calculation · 有界公开实现

计算结果契约类型化. **算法和输出字节不变**.  [Agent 深入：从一份报告到持续执行与专家协作](https://hpoenixf.com/eff-agent-article/articles/open-etf-agent-v010-system-design) (open-walkthrough) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/core/calculation.mts) · [范围导读](local-knowledge.zh-CN.md)

### Child Results · 有界公开实现

交回原文与派生意见. **建议不能冒充原证据**.  [多专家 Agent：怎么证明专家的结论真的被主 Agent 用到了？](https://hpoenixf.com/eff-agent-article/articles/agent-subagent-contribution-evidence) (module-article) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/artifacts/child-results.mts) · [范围导读](local-knowledge.zh-CN.md)

## L5 · 结果发布与交付

### Main → Report · 有界公开实现

接回来源后保存报告. **完成宣称要有回执**. 这是既有 Owner 的调用位置，不另算独立模块。 [从第一份可回读报告开始：Open ETF Agent v0.1](https://hpoenixf.com/eff-agent-article/articles/open-etf-agent-v01-first-readable-report) (open-walkthrough) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/artifacts/report.mts) · [范围导读](report-review.zh-CN.md)

### Report · 有界公开实现

核验不可变报告原件. **报告原件、清单和原回执**.  [从第一份可回读报告开始：Open ETF Agent v0.1](https://hpoenixf.com/eff-agent-article/articles/open-etf-agent-v01-first-readable-report) (open-walkthrough) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/artifacts/report.mts) · [范围导读](report-review.zh-CN.md)

### Financial Report · 有界公开实现

复算锚定原始页的财报. **仅 CLI，不调用模型或 OCR**.  [从第一份可回读报告开始：Open ETF Agent v0.1](https://hpoenixf.com/eff-agent-article/articles/open-etf-agent-v01-first-readable-report) (open-walkthrough) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/finance/report/financial-report-report.mjs) · [范围导读](report-review.zh-CN.md)

### Artifact / Revision · 有界公开实现

保存不可变版本. **文件存在 ≠ 正式发布**.  [报告已经生成，为什么还不能直接分享？](https://hpoenixf.com/eff-agent-article/articles/agent-artifact-version-access-sharing) (module-article) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/artifacts/store.mts) · [范围导读](report-review.zh-CN.md)

### Publication · 有界公开实现

持久化分段与回答版本. **有序分段与恢复需要显式启用**.  [Agent 已经生成答案，为什么还需要一个独立的发布系统？](https://hpoenixf.com/eff-agent-article/articles/019-agent-answer-publication) (module-article) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/artifacts/publication.mts) · [范围导读](report-review.zh-CN.md)

### Report Review · 有界公开实现

对冻结正文提复核意见. **建议性复核，不作认证**.  [报告写完以后：让 Agent 查证、协作，再独立复核](https://hpoenixf.com/eff-agent-article/articles/open-etf-agent-report-review-workshop) (workshop) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/artifacts/review.mts) · [范围导读](report-review.zh-CN.md)

## L6 · 用户界面

### Loopback Reader · 有界公开实现

回读报告和附件. **本机 HTTP；非完整 Web UI**.  [Agent 深入：从一份报告到持续执行与专家协作](https://hpoenixf.com/eff-agent-article/articles/open-etf-agent-v010-system-design) (open-walkthrough) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/reader/server.mts) · [范围导读](module-guide.zh-CN.md)

### Local Research GUI · v1.3.9 增强

原始研究报告冷读. **底层故障不误报缺失**. 这是既有 Owner 的调用位置，不另算独立模块。 [“接着聊”不等于“接着执行”：Agent 对话接纳与任务接续的设计](https://hpoenixf.com/eff-agent-article/articles/agent-conversation-admission-task-continuation) (module-article) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/gui-host/owner-saved-research.mts) · [范围导读](module-guide.zh-CN.md)

### Account Site · 有界公开实现

受邀登录与独立账户项目. **按需安装；未验证公网访问**.  [Agent 深入：从一份报告到持续执行与专家协作](https://hpoenixf.com/eff-agent-article/articles/open-etf-agent-v010-system-design) (overview) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/account/site.mts) · [范围导读](module-guide.zh-CN.md)

### CLI Delivery Eval · 有界公开实现

回放并对比已保存的测评样本. **仅离线，不判断回答语义质量**. 这是既有 Owner 的调用位置，不另算独立模块。 [从第一份可回读报告开始：Open ETF Agent v0.1](https://hpoenixf.com/eff-agent-article/articles/open-etf-agent-v01-first-readable-report) (open-walkthrough) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/public-eval-cli.mjs) · [范围导读](module-guide.zh-CN.md)

### Portable Report Bundle · 有界公开实现

离线阅读已保存的正文. **公开引用与内容校验**. 这是既有 Owner 的调用位置，不另算独立模块。 [从第一份可回读报告开始：Open ETF Agent v0.1](https://hpoenixf.com/eff-agent-article/articles/open-etf-agent-v01-first-readable-report) (open-walkthrough) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/report-bundle-cli.mjs) · [范围导读](module-guide.zh-CN.md)

### ETF Snapshot Compare · 有界公开实现

对比已校验的快照，导出 HTML. **仅本地 JSON/CSV，不自动取数**. 这是既有 Owner 的调用位置，不另算独立模块。 [从第一份可回读报告开始：Open ETF Agent v0.1](https://hpoenixf.com/eff-agent-article/articles/open-etf-agent-v01-first-readable-report) (open-walkthrough) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/etf-compare-cli.mjs) · [范围导读](module-guide.zh-CN.md)

### Skill Author Preflight · 有界公开实现

预览实际加载的方法正文. **工具权限归调用方**. 这是既有 Owner 的调用位置，不另算独立模块。 [Skill 与普通 Prompt 有什么不同？从按需加载到脚本执行](https://hpoenixf.com/eff-agent-article/articles/agent-skill-from-markdown-to-callable-research) (module-article) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/skill-preflight-cli.mjs) · [范围导读](module-guide.zh-CN.md)

### Self-host Recovery · 有界公开实现

演练固定制品启动与回滚. **仅隔离样例，不切换托管流量**. 这是既有 Owner 的调用位置，不另算独立模块。 [Agent 深入：从一份报告到持续执行与专家协作](https://hpoenixf.com/eff-agent-article/articles/open-etf-agent-v010-system-design) (open-walkthrough) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/docs/deployment-recovery.md) · [范围导读](module-guide.zh-CN.md)

### Guest Session · 有界公开实现

短时访客会话与独立模型配置. **默认关闭；不读取 Owner 资料**.  [账户身份：如何隔离每个人的研究](https://hpoenixf.com/eff-agent-article/articles/agent-account-identity-private-scope) (module-article) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/guest/site.mts) · [范围导读](module-guide.zh-CN.md)

### Owner Portfolio · 有界公开实现

本地持仓、穿透与情景分析. **仅本地输入；不含托管界面**.  [账户身份：如何隔离每个人的研究](https://hpoenixf.com/eff-agent-article/articles/agent-account-identity-private-scope) (module-article) · [固定源码](https://github.com/hpoenixf/open-etf-agent/blob/b0d42c57d2e50ae090feb96b6bd821cd42794fb7/src/portfolio-ledger/cli.mjs) · [范围导读](module-guide.zh-CN.md)

[全部历史版本](module-guide.zh-CN.md#versions) · [独立文章覆盖资格](articles-and-code.zh-CN.md)

维护：只修改 module-status.json，执行 npm run docs:sync。新版本先核范围与证据再更新 reviewedVersion，不能只改版本号。

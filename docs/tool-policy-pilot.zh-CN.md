# 工具权限与并发的离线对照

试验入口为 `src/runtime/tool-policy.mts` 的 createToolPolicyPilot。每个已授权的 Run 复用同一实例。保留 prepareRuntime、validateScheduleCompositionScope、项目白名单和每轮工具筛选的所有限制。宿主传入这些检查后的 allowedTools、allowedDocuments 以及独立确认的公开文档清单。没有白名单时不提供任何工具。

| 工具 | 范围与副作用 | 入口及条件 |
| --- | --- | --- |
| read_page | 公开文档独立读取，默认 5 秒 | 工作台、游客、离线试用、定时、评测，仅限已选且公开的文档 |
| read_portfolio | 账户私有读取，按组合串行 | 仅工作台，执行时重新核对当前授权 |
| confirm_portfolio、confirm_memory_import、confirm_reminder | 按组合、记忆或提醒资源串行写入，默认 10 秒 | 仅工作台，必须有用户明确确认的不可变草稿和当前授权 |
| deliver_report | 外发 | 试验中全部禁用 |

工具调用只有 id、name、arguments。宿主从认证会话绑定主体和工作区，负责 grant、decision 和业务适配器。preview 只生成复核卡。用户确认后由受信宿主保存该卡的 ID、revision 和选择，decision 只读这条记录。模型不能自填确认。业务层必须用不可变的 draftId 和目标版本定位已预览的内容，在事务内再次检查版本并以 operationId 去重。对同一业务资源使用统一 ID，禁止用不同别名绕过排序。

同一实例的并发上限为 1 至 8，排队时间计入超时。超时后通知适配器中止，在实际执行结束前保留资源和名额。结果未知时核对原生回执，不自动补发。多进程的相同确认复用既有 action-confirmation 记录。跨进程的不同写入仍依赖业务存储的版本检查。

用 `node --test test/tool-policy.test.mjs` 复现。读取使用现有公开文档，站内提醒使用本地 SQLite；记忆导入与持仓确认是合成适配器。五种入口均验证了清单和实际执行。该对照不改线上执行器，不接外发和真实模型。

迁移时先对照各入口每轮实际可见工具和拒绝结果，保留原审批与预算。再逐个接入已核验的公开读取。写入须先有业务版本检查与原生回执，单次请求只交给一个执行器。出现额外工具、错序或未知结果时停止新接入，恢复既有串行入口，已派发任务留给原执行器完成或对账。

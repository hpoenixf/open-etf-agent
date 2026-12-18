# 长研究的分段交付与安全恢复

候选 `1.0.24` 在既有 Project → Session → Admission → Worker → Publication 路径中增加可选分段交付。正文段落、已读取的原始证据和已生成的图表一起提交，之后才允许消费者显示。新进程保留同一个 Run、原始截止时间、已结算预算和 Admission 记录。

此文记录 1.0.24 的公开实现与验收边界。最初独立验收基于 1.0.15，随后用 1.0.18 做增量验证；最终整合到已发布的 1.0.23，在固定源码 `aa431bb7926e8550ec0e7e80d2ee178f60f253d2` 上通过[完整 Runtime CI](https://github.com/hpoenixf/open-etf-agent/actions/runs/47122371187)和 [PostgreSQL CI](https://github.com/hpoenixf/open-etf-agent/actions/runs/47122371205)。隔离 PostgreSQL 17 验收也通过；这些运行时证据不证明生产部署、托管 GUI 或真实模型质量。

## 无凭据的完整演练

需要仓库声明的 Node `>=26.15.1 <27`。在仓库根目录运行，下列目录必须是新的空路径：

```sh
node src/research-recovery-cli.mjs demo init --project /tmp/etf-recovery-demo
node src/research-recovery-cli.mjs demo work --project /tmp/etf-recovery-demo --stop-after-part 1
node src/research-recovery-cli.mjs output --project /tmp/etf-recovery-demo --run synthetic-long-research
node src/research-recovery-cli.mjs demo resume --project /tmp/etf-recovery-demo
node src/research-recovery-cli.mjs output --project /tmp/etf-recovery-demo --run synthetic-long-research
```

演练导入合成文本索引与已有合法分发的合成 PDF，执行知识检索、真实 `pdf2json` 解析、物理页 1 和 3 读取、分两段交付、保存报告和最终 Publication。第二条命令在第一段提交后停止；第四条在新的 CLI 进程继续。整个演练不发送网络请求，也不需要模型密钥。每次模型尝试的原始序号写在项目私有目录的 `synthetic-model-attempts.jsonl`，可检查重复恢复没有增加请求。

这个便于复制的 demo 不生成图表。独立的完整路径验收使用同一 Project、现有 Deep 配置、Exa 搜索协议、真实网页/PDF 读取模块、现有 Financial Chart Skill、分段交付及最终 Publication；只替换网络端点为合成响应，并不替换 Session、Admission、工具执行或图表实现。

## 现有项目的启用方式

创建项目时，在既有配置中显式增加：

```json
{"researchDelivery":"ordered-research-delivery@1"}
```

这是配置字段片段；其余 gateway、capabilities 和 limits 继续使用原有完整配置。任务冻结后不能原地增加该字段，也不能通过恢复提高原来的预算、改写截止时间或切换来源。若项目自行限制 `allowedTools`，还需要在原白名单中明确加入 `send_answer_part`。

普通选源项目沿用原来的导入入口：

```sh
node src/research-recovery-cli.mjs project init --project /path/to/project --config /path/to/config.json
node src/research-recovery-cli.mjs source import --project /path/to/project --files /path/to/files.json
node src/research-recovery-cli.mjs submit --project /path/to/project --run research-001 --request /path/to/request.json
node src/research-recovery-cli.mjs resume --project /path/to/project --run research-001
```

`resume` 同时是首次执行和恢复入口：初始 `ready` 状态从原 Worker 开始。`submit` 只冻结和提交任务，不调用模型。带 Deep 和 Chart Skill 的现有 owner/public 请求仍由原 Project 校验，示例请求字段如下：

```json
{
  "question":"检索发行人的原始披露，读取具体 PDF 页，分段提交证据、图表和限制，完成最终研究。",
  "sourceManifestSha256":null,
  "researchDepth":"deep",
  "chartSkill":"financial-chart-agent@1",
  "ownerLinkedPdfRevision":"owner-public-linked-pdf@2",
  "authorization":{
    "providerApproved":true,
    "dataApproved":true,
    "costApproved":true
  }
}
```

该例要求原有 owner/public freeform 配置已允许对应的 web、linkedPdf 与 search 能力，且用户已授权 provider、数据与费用。授权字段必须反映实际授权，不能由恢复逻辑补写。CLI 仅从冻结配置的 `apiKeyEnv` 读取模型密钥。读取状态和已经交付的结果不需要密钥。原有模型/搜索 provider 是否可用、实时数据与金融语义质量不属于离线验收结论。

```sh
node src/research-recovery-cli.mjs status --project /path/to/project --run research-001
node src/research-recovery-cli.mjs output --project /path/to/project --run research-001
node src/research-recovery-cli.mjs cancel --project /path/to/project --run research-001
```

Ctrl-C/SIGTERM 停止当前 Worker；`cancel` 明确取消同一个任务。两者都不删除已提交内容。取消之后，恢复入口只读回结果。

## 能继续什么

| 观察到的原状态 | 恢复入口的动作 | 已有内容和结算 |
| --- | --- | --- |
| `ready`、`working-input`、已封存 proposal、`result-committed`、`result-consumed` | 交回原 Worker，从原 checkpoint 继续 | 旧序号、预算和内容保留 |
| `send_answer_part` 已提交，但工具结果尚未 checkpoint | 用同一个 call 的已提交 receipt reconcile | 不再插入、不再次扣工具账 |
| 原 lease 仍有效 | `wait-owner`，不抢占 | 等原 owner 或租约到期 |
| `model-reserved` 或模型流断开后结果未知 | 只读 `model-outcome-unknown` | 不重发模型 POST，不退款或清 ticket |
| 外部工具已 dispatched，但结果没有可证明的持久 receipt | 只读 `tool-outcome-unknown` | 不偷偷再查一次，不声称已知成功或失败 |
| 用户问题尚待回答 | `await-response` | 沿用既有响应入口 |
| 用户已取消、任务已完成或失败 | 只读 | 原正文、引用、图和最终 Publication 均保持 |
| 原期限到期且 checkpoint 可安全进入 | 由原 Worker 结算期限 | 不延长期限，不重建 Run |

恢复观察是保守的：除本候选的已提交分段 receipt 外，它不会自动探测或重放不确定的工具操作。原 Worker 仍保有各工具原本的 reconcile 能力；直接调用原 work 入口也必须遵守已有 `TOOL_OUTCOME_UNKNOWN` 规则。人工开启一次新的研究必须使用新的任务身份，不能把它称为旧任务续跑。

## 分段协议与消费者契约

模型通过现有工具扩展机制调用：

```json
{
  "partId":"verified-comparison",
  "text":"本段完整正文；保留所有空格、换行和 Unicode 字符。\n",
  "sourceRefs":["PDF:web-pdf-page:sha256:<实际已消费的 sourceRef 摘要>"],
  "chartCallIds":["本 Run 中已成功消费的图表工具 call ID"]
}
```

可引用原有 Source ID、结果引用、网页页引用、PDF 页/单元格引用；引用必须来自同一个 Run 在该分段之前已经成功消费的原文读取。本地 Source 还必须匹配原 Host 已注册的 acquired result，包括文本摘要和 PDF/web 身份；普通插件返回一个形似 Source 的对象不会获得原文资格。搜索片段、未执行工具名、猜出的 URL、未来结果和其他 Run 的引用都不能成为原页证据。图表必须是同一个 Run 已成功消费的图表工具结果；`unavailable` 图表不能交付。所有原始来源字段和图表视图随正文一起锁定，不要求恢复时再次下载 PDF 或重新绘图。

单段最多 64 KiB 正文、8 个引用、4 个图；序列最多 32 段，每段含快照最多 768 KiB，总快照最多 8 MiB。超限明确拒绝，不截断或改写内容。

`readResearchDelivery({projectDir,runId})` 返回 `research-delivery@1`，其中 `parts` 按 `receipt.ordinal` 升序排列。每个元素包含：

- `content.text`：原始 UTF-8 文本，不 trim、不重排、不重新生成。
- `content.citations`：引用、原调用 ID、原始来源快照。
- `content.charts`：原图调用 ID 和完整已生成的结果/视图。
- `receipt`：原 Run/root、partId、callId、ordinal、正文与 payload 摘要、前一段摘要、链摘要。

前端或私有 GUI 应以 `runId + ordinal + chainHash` 去重，显示时只读取这个有序列表；重新连接先读全序列，再从已有 ordinal 后追加。保留已显示段落，不用新的临时流覆盖。修正已有结论要追加一个新段，并说明修正关系，不能使用同一 partId 覆盖。

`workResearchTask` 的可选 `onDelivery` 只是提交后的通知。通知丢失或消费者抛错都不能撤销持久提交；消费者必须通过上述读接口恢复。`readResearchOutput` 在最终报告之前返回 `kind: "partial-answer"` 和 `delivery`，完成后在原 output 上附带同一 `delivery`。最终回答继续由原 Publication 管理。运行状态为 failed/cancelled 时仍必须显示之前的分段，不能因为最终图表列表为空而清空旧图。

公开交付包含 CLI 与该接线契约。没有改造或声称验收私有 GUI。一次 transport delta、模型 reasoning、未封存流片段都不等于已提交正文，因此它们不进入可恢复列表。

## 存储与合并边界

分段是原 Session 中的一个可选表，在原 writer/fence 校验和原短事务中写入。摘要链用于检测损坏和错序；Session 冷读会核对原调用、原任务定义、已消费证据和内容摘要。发现损坏直接失败，不把旧状态变成空结果。保留旧数据库备份；旧二进制不识别新可选表时会拒绝打开，不允许以删除新表降级。

原 Runtime、Admission、任务生命周期和最终 Publication 没有另起实现。受控研究把 `send_answer_part` 放入已有 delivery 工具类别，与渲染图表和保存报告一致；它不消耗证据检索额度，但仍占用原模型轮次和有界分段容量。

本候选只支持普通 root 研究。动态受保护知识、子任务交付和定时任务组合在启用前明确拒绝，避免绕开原来的撤权/生命周期语义。已有本地知识与 PDF 混合源由原协议读取，知识索引只接收文本 catalog 文档，Runtime 的原文白名单仍保留文本和 PDF。

2026-12-03 的补充验收已覆盖已发布 v1.0.18 PostgreSQL 存储，以及独立本地组合的 v1.0.23 fallback 边界；配方、原始回执与对应源码摘要见 `engineering/v124-integration-20261203.md` 和 `engineering/v124-fallback-20261203.md`。这不表示 .23 已进入本候选或已经合并发布。合并时仍须在最终组合制品的目标存储和 fallback 策略上，做一次“首段已提交 + 模型请求未知”的真实进程停机/新进程恢复，核对已交付 bytes、原票据/扣账与零隐式重发，并保留受控研究的 delivery 分类。

## 可复现验收

```sh
node --test --test-concurrency=1 test/research-recovery-process.test.mjs test/research-recovery-project.test.mjs
node scripts/build.mjs
```

进程套件通过 `SIGSTOP` 锁定真实故障窗口，再 `SIGKILL`，让原 lease 过期后启动不同 PID。覆盖首段提交未 checkpoint、首段消费后、工具成功未落库、模型断流、进行中模型、取消、最终 Publication 后、两个恢复进程、重复 partId 和损坏数据库。断流用真实流解析器读取被截断的合成 SSE；外调计数与 Admission ticket 都从隔离目录回读。

所有 PDF/网络响应/账本均为合成测试材料。支持的 Node 版本、完整测试输出、首轮失败修复记录和精确验证命令见 `engineering/v124-verification.json` 及对应 TAP 回执。它们证明隔离故障恢复路径，不证明实网 provider、生产存储或真实投资研究已经运行。
## PostgreSQL integration amendment (2026-12-03)

The candidate now composes with the published v1.0.18 Session/Admission persistence protocol. Ordered sections use that owner's existing row adapter, writer fence and synchronous transaction; Project output uses the same persisted PostgreSQL binding as work and inspection. There is no alternate queue or local SQLite fallback for a PostgreSQL-marked project.

The original PostgreSQL schema v1 remains usable for ordinary projects without the optional table. Ordered delivery requires a separately installed capability. Apply the original `postgres-runtime.sql` first for a new database; for an existing v1 database, preserve it and apply only the additive migration as its migration owner:

```sh
psql -X -v ON_ERROR_STOP=1 -v runtime_role="$OPEN_ETF_RUNTIME_ROLE" \
  -f scripts/deploy/postgres-research-delivery.sql
```

The build also ships this file at `dist/scripts/deploy/postgres-research-delivery.sql`. The migration adds only an RLS-scoped, append-only delivery table. It does not replace a schema, reset owners, clear old Runs/tickets, or change settled usage. The application role cannot create or update/delete/truncate this table. Repeating the migration refuses the existing table and rolls back; inspect its original outcome before further operator action. Close existing owner handles and reopen the project after migration so capability checks observe the installed table.

Before that explicit migration, a Run declaring ordered delivery fails with `DELIVERY_SCHEMA_NOT_INSTALLED` before any model dispatch. Existing ordinary v1 Runs remain readable and runnable. A missing capability for an already declared delivery Run fails closed instead of returning an empty delivery ledger.

The isolated qualification uses a disposable PostgreSQL 17 cluster and a non-superuser runtime role. It retains an original completed Run, Publication and Admission history across migration; performs actual SIGKILL and new-PID recovery after a committed section and during a later model request; and exercises the public Project CLI through cold output/resume. No local database files are created by those PostgreSQL paths. Run:

```sh
V124_NODE=/absolute/node26 \
V124_PG_BIN=/absolute/postgresql17/bin \
bash scripts/acceptance/v124-postgres.sh
```

The script creates its own loopback database and accepts no hosted database URL. `engineering/v124-integration-20261203.md` and its receipt distinguish this qualification from the earlier SQLite-only result and from .23 fallback composition or production deployment.

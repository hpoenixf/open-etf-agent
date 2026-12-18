# 定时研究：确认、执行记录与投递证据

此候选把一次性任务、固定间隔任务、每日任务和 09:00/20:00 早晚报放进同一
PostgreSQL 调度模型。CLI/API 负责设置和确认，原 Research Project/Worker
负责生成，现有 SMTP adapter 或宿主邮件服务负责中继。邮件由每个任务单独选择。
任务定义、原生预确认、执行结果和邮件结果分别保存，刷新、重启和重复回执不会
抹掉已经生成的正文。

入口：`node src/schedule-delivery/cli.mjs --help`。
编程入口：`createScheduledDelivery`、`createNativeScheduledGenerator`、
`createScheduledDeliveryHandler`、`createScheduledDeliverySmtpAdapter`。
本候选不安装定时器、不接管已有生产调度、不部署 GUI。

## 1. 复现验收

### 无 PostgreSQL：验证投递回执缺失

用已修复的 Node 26.15.1 从仓库根目录运行这个本地适配器契约用例：

```sh
npm ci --ignore-scripts --no-audit --no-fund
node --test --test-name-pattern="^service retains" test/schedule-delivery-adapter-contract.test.mjs
```

预期只运行 1 个用例，失败和跳过均为 0。假邮件适配器返回 `accepted`，但不提供回执。
用例先确认[原报告仍保存为已生成](../test/schedule-delivery-adapter-contract.test.mjs#L111-L117)，
再检查第一次 tick 的投递结果是
[`delivery_unknown` 且 `delivered: false`](../test/schedule-delivery-adapter-contract.test.mjs#L160-L163)。
第二次 tick 不再投递，[传输调用总数仍为 1](../test/schedule-delivery-adapter-contract.test.mjs#L164-L165)。
该检查只用合成报告与假传输，不连接 PostgreSQL，也不需要 API 密钥或真实邮箱。
它不替代下面的 PostgreSQL 集成验收。

### PostgreSQL 集成验收

使用仓库锁定依赖和 Node 26.15.1。PostgreSQL 与 `pg` 由运行宿主提供；若尚未
合入 1.0.18 的依赖，可把 `pg@8.23.1` 安装到独立的运行目录，给 CLI/验收脚本
传它的绝对入口路径。无需修改本仓库的 package/lock。

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm install --prefix /tmp/open-etf-schedule-driver --ignore-scripts --no-audit --no-fund pg@8.23.1
V127_NODE=/absolute/path/to/node-26 \
V127_PG_BIN=/absolute/path/to/postgresql/bin \
V127_PG_DRIVER=/tmp/open-etf-schedule-driver/node_modules/pg/lib/index.js \
bash scripts/acceptance/v127-postgres.sh
```

脚本每次 `initdb` 一个新临时 cluster，只监听 `127.0.0.1`，结束时停止并清理。
它不读取生产数据库变量。默认临时端口 55427；可用 `V127_PORT` 指定另一个空闲
端口。需以能运行 `initdb` 的普通用户执行。`V127_KEEP_DATA=1` 只用于保留本次
临时数据排查，默认关闭。

验收包括真实 PostgreSQL 事务竞争、四个独立 CLI 进程、三处 `SIGKILL`、
PostgreSQL 实际重启、可控时钟、假邮件和原生 Research Worker。假邮箱统一为
`example.invalid`，假传输没有邮件网络调用。组合验收见[本页记录](#2026-12-03已合入-18-后的独立组合验收)。

## 2. 设置与确认

本地 CLI 的调用者是持有明确数据库及私有 journal 目录的操作人。网络 API 仍须
由宿主认证 owner；不能把 CLI 的角色约定直接当成公开 HTTP 身份验证。

先选择独立测试数据库和目录：

```sh
export SCHEDULE_DELIVERY_DATABASE_URL='postgresql://local_user@127.0.0.1:55427/postgres'
node src/schedule-delivery/cli.mjs init \
  --workspace example-owner --journal /absolute/private/schedule-journal \
  --namespace schedule_example --driver /absolute/path/to/pg/lib/index.js
```

以下命令均携带同一组 `--workspace`、`--journal`、`--namespace`、`--driver`。
`--conversation` 默认 `schedule-cli`。普通读操作不会初始化或重建数据库。

创建请求文件 `create.json`：

```json
{
  "operation": "create",
  "taskId": "index-morning",
  "definition": {
    "title": "指数研究早报",
    "question": "根据宿主为本次任务选定的证据，整理指数、行业与宏观的主要变化，列明来源和缺失证据。",
    "briefing": "morning",
    "emailEnabled": false,
    "maxLatenessMs": 60000
  }
}
```

`briefing: "morning"` 默认每日 09:00，`"evening"` 默认每日 20:00，时区默认
`Asia/Shanghai`。两者只是统一任务模型的预设，执行及邮件记录没有单独分支。

```sh
node src/schedule-delivery/cli.mjs draft ... --id create-morning --input create.json
node src/schedule-delivery/cli.mjs confirm ... --id create-morning --revision RETURNED_REVISION
node src/schedule-delivery/cli.mjs draft-inspect ... --id create-morning
node src/schedule-delivery/cli.mjs list ...
```

这里的 `...` 表示重复前面的公共参数；`RETURNED_REVISION` 必须使用实际返回的
revision。草稿不会启动任务。确认只能引用已保存的卡片，不能顺便修改题目、
收件人或时间。确认期限默认 15 分钟。重复确认读取同一事务回执；取消或过期
的草稿不会重新生效。`cancel-draft` 取消的是未执行卡片，下面的 `cancel` 操作
取消的是已建立任务。

### 时间和管理操作

| 设置           | `timing` 示例                                      | 语义                                                      |
| -------------- | -------------------------------------------------- | --------------------------------------------------------- |
| X 分钟/小时后  | `{"kind":"relative","amount":10,"unit":"minute"}`  | 预览时冻结实际时刻；重试不重新计时                        |
| 一次性绝对时间 | `{"kind":"once","at":"2027-01-10T09:00:00+08:00"}` | 必须带偏移量并且仍在未来                                  |
| 固定间隔       | `{"kind":"interval","everyMinutes":60}`            | 从预览时刻加一周期开始；可用带偏移量的 `firstAt` 指定首期 |
| 每日           | `{"kind":"daily","localTime":"20:00"}`             | 支持 `Asia/Shanghai`、`UTC`；其他每日时区明确拒绝         |

固定间隔表示经过的分钟数；不会伪装成跨夏令时的每日墙上时钟。本候选没有
cron 表达式或其他每日时区的 DST 规则。

暂停、恢复、取消都先产生新卡片。例如：

```json
{"operation":"pause","taskId":"index-morning","expectedRevision":1}
```

把 `operation` 改成 `resume` 或 `cancel`，并使用当前 `expectedRevision`。
改期使用 `reschedule`，同时给出完整的新 `definition`。读取当前任务后按实际
revision 填写；两个并发修改卡片只有一个可以采用原 revision。每次成功修改
生成新的不可变版本，旧报告和旧执行记录继续可读。

暂停期间不生成追发积压。恢复后选择下一个未来时刻，并保留暂停窗口的审计
记录。取消会禁止未来 occurrence、取消尚未派发的邮件，并持久保留已进入外部
调用的已知/未知状态。原生取消请求若遇到存储中断，后续 sweep 会从已保存的
请求继续核实；不会靠重复点击来维持取消效果。

## 3. 原生执行和重启

`createNativeScheduledGenerator` 复用已有 `createNativeOnceSchedulePort`、
`scheduleRunId`、`workResearchTask(requireFreshSchedule: true)` 和
`readResearchReport`。没有第二套模型执行引擎。

原 Session 要求在到点之前确认 occurrence。因此 owner 确认时先预备首个未来
原生 occurrence；周期任务完成 sweep 后预备下一次。队列中的 `preparation`
单独记录 `pending/preparing/prepared/unknown/failed`。原生预确认结果丢失时，
新进程只读核对原生 definition、source manifest、config 和计划时刻。尚未证明
预备成功的到期任务会留下 `NATIVE_SCHEDULE_NOT_PREPARED`，不会偷偷改时间再跑。

宿主配置 native generator 时提供：

```js
import {createNativeScheduledGenerator} from './src/schedule-delivery/native.mjs';

const generator = createNativeScheduledGenerator({
  project: { workspaceId: ownerWorkspaceId, projectId: existingProjectId, projectDir: ownerProjectDir },
  resolveProject: async ({workspaceId, taskId, occurrenceId, question, schedule}) => {
    // 从宿主自己的已授权记录解析；同一 occurrence 重启后必须保持同一绑定。
    return resolveStoredOccurrenceEvidence({workspaceId, taskId, occurrenceId, question, schedule});
  },
  resolveControls: async selector => resolveExistingWorkerControls(selector)
});
```

`project` 固定宿主已授权的队列空间、目录和已有 Project UUID；`resolveProject`
只返回当期 `sourceManifestSha256`、可选的 `expectedConfigSha256` 和
`authorization`，不得重新选择 Project。这些来自宿主已确认的项目配置，不能
从模型正文或浏览器的 confirm 请求中读取。每期证据的选择和更新属于原有数据
流程；本候选不重新实现新闻检索或 PDF 下载。原生预确认冻结当期证据绑定，
宿主须保证动态数据的选取时机符合报告需要。

CLI 可直接传 `--project DIR --project-id UUID --manifest SHA --expected-config SHA`，或者通过
`--host /absolute/private/host.mjs` 加载可信本地模块。模块导出
`openScheduledDeliveryHost({workspaceId, options, env})`，返回 `generator`、
`resolveDestination`、`mailTransport`，以及需要的 `authorization/resolveControls`。
固定参数会自动构建上述原生 generator。其启动/领取前必须确认已有 Project UUID、
PostgreSQL runtime 绑定及库可用性；需显式配置 `OPEN_ETF_AGENT_RUNTIME_STORE=postgres`
和 `OPEN_ETF_AGENT_RUNTIME_DATABASE_URL`。不新建 Project，不从旧目录回退 SQLite。
队列和 Project 可使用不同权限的连接，但都只能使用 PostgreSQL。自定义宿主仍须使用
已授权的 Project 解析；如果调用原生 Worker，应使用上述适配器，不能另启一个执行
循环。live 项目的原有审批和凭据要求不变。

```sh
node src/schedule-delivery/cli.mjs tick ... --host /absolute/private/host.mjs --limit 16
node src/schedule-delivery/cli.mjs history ... --task index-morning
node src/schedule-delivery/cli.mjs occurrence ... --id RETURNED_OCCURRENCE_ID
```

`tick` 是一次有界 sweep，不会后台安装 cron。宿主现有 worker/调度循环可以调用
它。单次最多执行 `limit` 个生成任务，并有界记录错过的时刻；`moreDue: true`
说明还有尚未登记的积压时刻。迟于 `maxLatenessMs` 的 occurrence 记为 `missed`，
保留在历史里，不追发过期报表。默认外部调用 lease 为 5 分钟；到期只进入未知
状态，不授予另一 worker 再次调用模型或邮件的权限。

## 4. 邮件和回执

开启邮件必须在 definition 中明确 `emailEnabled: true`，且宿主在预览时解析到
已验证、启用的收件人。数据库只存 `recipientRef` 和验证版本；地址与凭据留在
宿主。派发前再次读取收件人配置，地址/验证版本发生变化就明确阻止旧任务发送。

已有 SMTP 配置可以通过薄适配器直接接入：

```js
import {createScheduledDeliverySmtpAdapter} from './src/schedule-delivery/smtp.mjs';

export function openScheduledDeliveryHost({workspaceId, env}) {
  if (workspaceId !== env.SCHEDULE_DELIVERY_OWNER_WORKSPACE) throw new Error('Unknown owner');
  return createScheduledDeliverySmtpAdapter(env, {workspaceId});
}
```

这个模块可配合 CLI 的 project/manifest 参数。它原样复用
`ETF_SCHEDULED_SMTP_*` 配置与已有 SMTP transport。创建 adapter 不发送邮件；
本轮验收只使用假传输，并未配置真实 SMTP。队列和已有 transport 使用同一个
64 位十六进制幂等 key。SMTP 自身是否支持供应商去重不会被当成保证。

| 记录                            | 意义                                                              |
| ------------------------------- | ----------------------------------------------------------------- |
| occurrence `scheduled`          | 等待冻结计划中的时刻；native preparation 单独可查                 |
| occurrence `generated`          | 完整正文、原生 revision 和 SHA 已核验并保存                       |
| occurrence `generation_unknown` | 模型/生成结果缺少可核实收据；不会自动再执行                       |
| occurrence `generation_failed`  | 已确认的拒绝，或到点仍没有可证明的原生预确认                      |
| delivery `off`                  | 该任务没有开启邮件                                                |
| delivery `pending`              | 尚待生成完成或传输配置就绪                                        |
| delivery `dispatching`          | 本次外部调用 intent 已持久化，结果尚未收回                        |
| delivery `relay_accepted`       | 邮件中继已接受，`delivered: false`                                |
| delivery `delivery_unknown`     | 连接/进程中断等导致结果未知，禁止自动重发                         |
| delivery `failed`               | 明确未派发或已验证的投递失败；`dispatched` 区分两者               |
| delivery `delivered`            | 有匹配原 occurrence、attempt、report SHA、幂等 key 的可信投递回执 |
| delivery `cancelled/blocked`    | 被取消或因生成结果未确定而阻止派发                                |

邮件正文与已保存的报告采用相同 UTF-8 字节和 SHA。中继接受不能改写为“用户
收到”。没有投递回执的 SMTP 流程可以一直停在 `relay_accepted`。

可信回调调用 `service.receipt(event)`；事件字段为 `eventId`、`occurrenceId`、
`attemptToken`、`idempotencyKey`、`reportSha256`、`status` 和 `receiptId`。
`status` 支持 `accepted/delivered/failed/unknown`。相同 event 重放幂等，改写
既有 event 或把已 delivered 改成 failed 会拒绝。更弱的迟到状态不覆盖更强
证据。宿主必须先验证供应商回调签名及账号归属；公开 owner HTTP handler 没有
“伪造投递成功”的写入口。本地 `receipt --input JSON` 面向持有真实或合成验证
回执的操作人，不代表发送了一封邮件。

## 5. 私有 GUI 接线契约

`createScheduledDeliveryHandler({trustedOrigin, resolveSession, resolveService})`
不自带登录，也不从请求正文读取 workspace。宿主应返回已认证 owner session，
并把 service 固定到该 workspace、conversation 和私有 journal 目录。

| 方法和路径                                      | 用途                                       |
| ----------------------------------------------- | ------------------------------------------ |
| `POST /api/scheduled-delivery/draft`            | `{id,intent,ttlMs?}`，显示确认卡           |
| `POST /api/scheduled-delivery/decision`         | `{id,revision,choice:"confirm"或"cancel"}` |
| `GET /api/scheduled-delivery/drafts/:id`        | 刷新后的卡片、决定及原回执                 |
| `GET /api/scheduled-delivery/tasks`             | 当前统一任务列表                           |
| `GET /api/scheduled-delivery/tasks/:id`         | 当前 revision 和 nextDue                   |
| `GET /api/scheduled-delivery/tasks/:id/history` | 旧 revision、全部执行和邮件状态            |
| `GET /api/scheduled-delivery/occurrences/:id`   | 当期完整报告与可追溯 SHA                   |
| `GET /api/scheduled-delivery/audit`             | 当前 workspace 的有界审计页                |

写请求要求可信 origin、JSON 和有界请求体。guest、其他 workspace 或不匹配的
宿主 service 返回 404；存储不可用返回错误，不用空列表冒充任务消失。

已有 Watch/digest 设置需要宿主显式转成统一任务草稿，由 owner 确认。这里没有
读取或迁移正在运行的生产计划。接线时必须保证同一个项目只有一个调度唤醒
负责人，避免旧 Watch/digest worker 和新 manager 同时驱动同一原生 occurrence。

## 6. 已验证与合并门

已验证的是公共 CLI/API、真实临时 PostgreSQL、原生 report 生成、受控进程
中断、数据库重启和合成邮件收据。真实邮箱到达、实际供应商回调认证、私有 GUI
挂载、生产 Postgres 角色/权限、真实 provider 与新闻源更新均未在本轮运行。
本候选保留明确的未验证边界，不把隔离验收写成已上线。

**合并时必须验证的一件事：** 在选定的私有宿主中，确认同一 workspace 的
once/Watch/digest 只由一个调度负责人唤醒，并用已合入的 1.0.15/.16/.18 完成
一次“owner 确认 → 未来 native occurrence → 原 Worker → 保存报告 → 假邮件
中继接受 → 冷启动只读回读”的组合检查，确认 guest 无法读取或触发。

### 2026-12-03：已合入 .18 后的独立组合验收

在 main `4f4b479279faed343520117fd4adef85d4c8119d` 的 .15/.16/.18 实现上，
已补一次原生 PostgreSQL Project 的完整组合验证：两个受限数据库角色、确认未来
任务、原 Worker 提交报告、queue 尚未结算时实际 `SIGKILL`、PostgreSQL 重启、
新 CLI 回读原报告并结算一次假邮件中继，随后再次冷读。正文、版本、三张原
Admission 票据和 `{model:3,tool:2}` 用量均未变化，Project 没有创建 SQLite。
中继仍标为 `relay_accepted` / `delivered:false`，没有真实邮件。

可用 `V127_NODE=/absolute/node26 V127_PG_BIN=/absolute/postgresql17/bin bash
scripts/acceptance/v127-project-postgres.sh` 复现。脚本新建隔离 cluster，复用原
.18 SQL，显式初始化调度 schema 后才运行受限角色。此增量 **1/1 通过**；原有
27 项基础验收未重跑。
私有宿主的实际登录接线、生产角色和唯一调度唤醒负责人仍须由部署方核验。

### 2026-12-04：1.0.27 集成候选复验

[固定候选源码](https://github.com/hpoenixf/open-etf-agent/tree/fd432d2874e09d821844db9fc158896aa39eb917)使用锁定依赖，
在 Node 26.11.1 和隔离的 PostgreSQL 17.11 中执行上述组合检查，**1/1 通过，无跳过**。
实际终止 Worker 并重启数据库后，新进程原样读取 624 字节报告、三张准入票据以及
3 次模型、2 次工具的合成用量。重复确认和 tick 没有新增生成，假邮件中继只接受一次。
未调用真实模型、发送真实邮件或改变托管调度；中继接受不等于收件。

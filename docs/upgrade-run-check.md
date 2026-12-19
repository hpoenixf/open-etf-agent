# Before stopping one PostgreSQL workspace / 单工作区升级前核查

Follow [the PostgreSQL cutover guide](hosted-project-postgres.md) to pause intake and scheduler writers. Keep the old launcher and the paired project directory and database checkpoint. Run this command from the reviewed candidate with the existing restricted runtime login. Supply its URL through the secret store in `OPEN_ETF_AGENT_RUNTIME_DATABASE_URL`. The migration role is unnecessary.

先按[切换指南](hosted-project-postgres.md)暂停接单和定时写入，保留旧程序及同一时点的项目目录和数据库备份。在候选构建中运行命令，用原运行角色，通过密钥管理配置上述环境变量。无需迁移权限。

Prepare a private inventory from the installed deployment's independent admission records. Include the original project UUID, installed release version, and **every** immutable task ID, including scheduled tasks and historical runs. Use an empty list only for a confirmed empty project. Never infer completeness by listing just the files visible to the candidate. If the inventory is unavailable, keep intake paused and reconcile the paired backup first.

用旧部署独立保存的接单记录准备私有清单。填写项目原始 UUID、已安装版本和全部任务 ID，包括定时任务和历史任务。只有确认从未接单时才填空数组。候选版本能看见的文件不足以证明范围完整。缺少清单时先核对备份，继续暂停接单。以下为合成示例。

```json
{"projectId":"ef374c19-a32d-4672-b7f9-c5d714ee9d82","installedVersion":"1.4.1","intakePaused":true,"taskIds":["example-task"]}
```

```sh
OPEN_ETF_AGENT_RUNTIME_STORE=postgres node src/research-project/upgrade-check.mts "$PROJECT_DIR" "$INVENTORY_JSON"
```

For a built archive use `dist/src/research-project/upgrade-check.mts` with its package metadata. The candidate version is read from its package. A task index starts at zero in your private inventory. A completed task can have a readable original and an incompatible Host at the same time. An example excerpt follows.

构建包使用 `dist/src/research-project/upgrade-check.mts`，保留候选包的版本信息。输出按私有清单从零编号。原答能读，旧 Host 仍可能无法恢复执行。结果节选如下。

```json
{"installed":"1.4.1","candidate":"1.5.0","declared":1,"complete":true,"status":"blocked","tasks":[{"index":0,"state":"completed","leased":false,"execution":"incompatible","pending":false,"uncertain":false,"output":"readable","children":[]}]}
```

| Exit | Status | Operator action / 操作 |
| --- | --- | --- |
| 0 | clear | No observed blocker in the declared research inventory. 仅清单内未发现阻塞。 |
| 1 | blocked | Drain active or waiting work on the installed version. Reconcile uncertain attempts by original receipt before retry. Isolate incompatible runs. 用旧版本收尾，按原凭据对账，隔离不兼容任务。 |
| 2 | unknown | Hold the switch. Check inventory, binding, runtime role, schema, connection and readback. 无法确认，先核对清单、身份、权限、连接与原答。 |

Reads use existing scoped owners. The check cannot discover an omitted namespace if both independent records and project files are incomplete. It samples separate read-only transactions. Repeat after any change or reopening intake. Protocol support alone does not authorize resumption. Other projects, Daily Watch, digest, mail outboxes and external schedulers need separate checks under the cutover guide.

本命令按原有权限逐项只读检查。若清单和项目文件同时遗漏同一作用域，无法据此发现。各项读取分属不同事务，状态变化或恢复接单后要重查。协议受支持不代表获准恢复执行。结果不能代表整台服务器，其他工作区、日报、摘要、发件箱和外部调度仍按切换指南另行核查。

## Reproduce with synthetic data / 隔离库复现

Use a disposable migrated database only. Set `OPEN_ETF_TEST_POSTGRES_URL` for its restricted role. The tests create synthetic projects and deliberately alter one test checkpoint to represent a legacy Host. The check itself does no writes.

仅在已迁移的临时数据库设置上述测试连接。测试会创建合成项目并改写一条测试快照模拟旧 Host，核查命令本身只读。

```sh
node --test test/postgres-runtime-upgrade-check.test.mjs test/result-consumption-delivery.test.mjs
```

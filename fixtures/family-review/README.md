# 两个家庭、一个顾问的合成复核

本例在已绑定的 PostgreSQL 账户工作台上运行。金额单位为人民币分，比例用基点。只使用合成材料。没有自动发送、交易、签署、定时任务或外部模型调用。

## 先跑离线样例

从仓库根目录执行下列命令。第一条覆盖权益归集、可见字段、目标和行业上限。其余命令打印待核请求，不写入数据库。

```sh
node --test test/family-review.test.mjs
node fixtures/family-review/demo.mjs ledger
node fixtures/family-review/demo.mjs meeting
node fixtures/family-review/demo.mjs milestone
node fixtures/family-review/demo.mjs rule
node fixtures/family-review/demo.mjs plan
```

公司期初现金 100 万元，家庭持有 60%，股权账面价值 70 万元。家庭的间接现金敞口为 60 万元，活期为零。股权账面价值单列。确认一笔有回执的 1 万元分配后，公司现金降至 99 万元，间接敞口为 59.4 万元，家庭活期增至 1 万元。期初数不得再包含同一笔分配。循环持有、持股超限和缺文件都会中止穿透合计，企业担保单列。可按版本重开变更前的时点。

## 启用和退出

在隔离测试环境按 [家庭账本说明](../household/README.md) 安装已有的 household_events 表并绑定所有者。使用独立的已开通账户分别登录，所有者与顾问各自保留原有工作区。所有者的私有绑定文件须显式添加 `"reviewAccounts":["synthetic-a"]` 才会启用本接口。空数组允许家庭复核并禁用全部持仓纪律账户。未配置该字段的项目保持关闭。写入及共享读取的审计均需 read 和 confirm 权限。

移除 reviewAccounts 即可停用，旧版服务启动前也应先移除该可选字段。无需回退表结构。使用 revoke 可终止一条委托，已下载的副本不能收回。当前实现仅提供账户 API 和测试示例，没有新建工作台页面。

## 从预览到共享

在对应账户的同源会话内向 `POST /api/account/family-review` 发送 JSON。请求体为 `{"projectId":"家庭项目 UUID","request":{...}}`。登录主体由服务端确定。下面是 request 的操作顺序。

1. 用 ledger 示例生成 preview。核对 draft.value 和 view，取出 draft.version 为 V。新记录的 parent 为 null，修订时填同一记录的当前确认版本。
2. 以 `{"action":"review","version":"V"}` 复核，再以 `{"action":"confirm","version":"V","confirm":true}` 确认。草稿 15 分钟后过期。并发修改只允许仍基于当前版本的一项确认。用 `{"action":"index"}` 查看版本，`{"action":"read","version":"V"}` 读取指定版本。
3. 执行 `node fixtures/family-review/demo.mjs grant V`，将 V 换成确认的版本。把 recipient 换成已绑定顾问的账户目录代号，按测试时钟设置 startsAt 和 expiresAt，单位为 Unix 毫秒。示例使用 2030 年的固定测试时间。授权不得晚于家庭绑定到期。member 仅记录成员代号，不授予权限。预览检查摘要中只有 treasury 的 cents，再按上一步确认授权版本 G。
4. 顾问使用自己的会话提交 `{"action":"shared","grant":"G","purpose":"asset-review","operation":"read"}`。结果只有选中账户的代号及金额。换家庭、换用途、读原件、转授权或默认导出均会被拒绝。
5. 所有者提交 `{"action":"revoke","version":"G","confirm":true}`。重新读取、历史回看和声明其他读取渠道均须经过同一校验。服务端不缓存摘要。审计只记主体代号、授权版本、渠道、操作、时间与结果。再次授权使用新的授权编号。

## 会议与任务

会议示例中的责任人使用合成顾问代号，须替换为已绑定的测试账号。确认会议 M 后，还需单独提交 `{"action":"deliver","version":"M","receipt":"manual-1","confirm":true}` 登记人工交付回执。此动作不发送邮件，也不构成法律签署。

会议授予使用 meeting-review 用途，target 填 M，objects 选 liquidity，fields 选 topic、task 和 attachments。议题与附件各自按角色过滤，导出需额外授予 export。改版后旧授权无法读取新材料，新版要重新复核、确认、登记交付和授权。下一场会议预览中的 carry 列出未完成任务。所有者完成任务需提供 evidence 代号。获授 complete 的责任人也可用 shared，指定 operation 为 complete、item 为 liquidity 并显式传入 confirm 为 true。

## 成长证据和投资纪律

- milestone 只需记录编号、目标和起止日。可补充每周时间、约束、证据和下次复核日。样例每周计划 4 小时，可用时间从 5 小时改为 1 小时后，缺口为 3 小时。修订仍需复核并确认。dialogue 使用当前确认版本和已有的长期分析模板，返回供用户核对的对话输入。只有明确选择 selection 并在读取时指定 preferences 为 true 才重读项目中当前有效的记忆。原文不进入复核日志。测试通过现有对话运行时和合成网关验证，不据此判断真实模型质量。
- rule 以账户、行业、有效期、来源、上限或下限及版本为依据。迁移输入只允许偏好候选。偏好只影响排序。自由文本走 interpret 并标为未自动核验。修改、停用和 rollback 都走预览、复核与确认。rollback 提供当前 parent 与同一条规则的历史 original。
- plan 样例使用 [合成持仓](../portfolio-ledger/january.json)，需先通过 [持仓授权](../portfolio-desk/README.md) 开放对应确认版本。示例按 2030 年 1 月 31 日复算。20% 上限下，21% 超出 1 个百分点。快照过期、缺分母或分类不完整时只给待核原因。以 `{"action":"replay","report":"报告摘要"}` 按原规则和原日期重算，仍须有账户和持仓读取权限。

## 集成验证

`test/postgres-runtime-family-review.test.mjs` 使用受限的本地临时 PostgreSQL 角色和合成会话，随 `bash scripts/acceptance/v118-postgres.sh` 运行。另可在具备 PostgreSQL 二进制的独立测试机运行下列命令，使用实际 Better Auth 登录、冷启动并撤权。测试创建一次性数据库，无需提供线上连接信息。

```sh
node scripts/install-account-deps.mjs
npm run build
OPEN_ACCOUNT_TEST_PG_BIN="$(pg_config --bindir)" node --test test/account-postgres.test.mjs
```

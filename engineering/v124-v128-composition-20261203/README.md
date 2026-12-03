# 1.0.24–1.0.28：稳定 1.0.18 上的最终组合验收

日期：2026-12-03，Asia/Shanghai。状态：五条独立 WIP 的隔离资格验收完成；未合并、发版或部署。

本轮先读取最新 main、规划、开放 PR 与既有候选。main 已从原共同底座 `7ecf21c8c3c0d6e069cd5cf2350e14f3feeaaa57` 前进到稳定 1.0.18 的 `4f4b479279faed343520117fd4adef85d4c8119d`。各 WIP 以普通单父提交纳入 `.16–.18` 的实际增量。本文补充之前的组合证据，不改写原历史回执。

## 固定输入

| 候选 | 本次组合固定输入 | 附件收尾情况 |
| --- | --- | --- |
| 1.0.24 | `c164a5ebb5ac12f93dd20c77a8918da8ca19a442` | 最终远端 `8c954872e758b2b3cceda146f69f1dc7efb6b955` 仅增加 docs/engineering；产品与测试字节相同 |
| 1.0.25 | `7f139e7898dc0f150c7086920601f975f7ba3260` | 无后续产品改动 |
| 1.0.26 | `4c2ae1afb1a98d71944fe0b43b289113ec3b2621` | 无后续产品改动 |
| 1.0.27 | `051b2818a8dd803fe0f52e4c58eb9409888945ce` | 无后续产品改动 |
| 1.0.28 | `25c1b95ba7e429c53968036e0e5693a75c1f1a2c` | 承载本目录的后续提交仅更新 engineering 证据 |

另在本地组合中应用原 `.23` 单提交 `359e19bf4b640c3e5610c570ece4ce68f8ac2808` 的八文件增量。两处 Admission 冲突保留稳定 `.18` 的 `db.row` 与既有占用/事务协议。解析补丁 SHA-256 为 `a5227830cdc6ed406605f54ed7d6144ea75c52636cc1639127e308aae6545017`；没有修改 `.23` 远端分支，没有把其产品源码写进独立 `.24` WIP。

组合为本地单父提交 `04e3f57026257df138c643106dc579aba703e601`，tree `34f141b0360aa76d84407dc5f79007fa59922cad`。锁定构建摘要为 `bdfe0dc261f856b0015ccb1ba0c3a61dbc683fc374239f64a80e16135485476f`。未创建或推送组合分支。

## 本轮修正和已关闭的边界

`.24` 改用既有 Session rows 接口与 Project PostgreSQL binding；分段表成为显式附加迁移。当前运行角色只有通过附加表的权限、RLS 和 append-only 校验，才获得该能力。普通角色缺少附加 INSERT 权限仍能读取原普通项目；声明分段交付的任务在 dispatch 前明确失败。原核心表要求和旧状态均保留。

`.28` 原校验器会拒绝稳定 `.18` 合法附带的 SQL。现在将两份经过审查的迁移纳入精确的 native build 资产合同，同时仍逐一核对固定 Git 路径集合和 blob。遗漏、改写、额外 SQL 以及锁定后篡改都会失败。旧基线构建已由新工具实际 capture/lock；即使文件名被允许，只要固定源码没有该文件，添加它仍返回 `QUALITY_BUILD_SOURCE_SET_MISMATCH`。

`.25` 增加真实 CLI 的受控 acquire 成功/拒绝路径证据；`.26` 补齐稳定制品上的冷命令链；`.27` 补齐实际原生 Project、低权限角色、进程终止和 PostgreSQL 重启组合。这些线复用了原业务实现。

## 最终共享验证

运行环境：Node 26.11.1、临时 PostgreSQL 17.12、合成 provider 传输与假邮件中继。数据库验收结束后均停止，不连接生产。

| 最终组合路径 | 结果 | 原始证据 |
| --- | --- | --- |
| 公开 Project 冷入口与搜索 → PDF → 图 → 分段 → 最终报告 | 2 passed，0 failed/skipped | [TAP](project-shared.tap)、[命令](project-shared.json) |
| 原普通 PG schema/角色与分段能力；公开 Project 选定 PG scope | 2 passed，0 failed/skipped | [TAP](project-postgres-shared.tap)、[命令](project-postgres-shared.json) |
| 原生报告提交后 SIGKILL、实际 PG 重启、新 CLI 收敛与假中继 | 1 passed，0 failed/skipped | [TAP](schedule-postgres-shared.tap)、[命令](schedule-postgres-shared.json) |
| 最终五线 + `.23`：首段后明确拒绝、未封存流；两次冷恢复 | 2 passed，0 failed/skipped | [TAP](fallback-postgres-shared.tap)、[命令](fallback-postgres-shared.json) |
| packaged 财报 acquire/import → 原页 → lock → report → offline verify/recompute/trace | 11 个 CLI 子进程 exit 0；14 个成员逐字节相同 | [财报回执](financial/receipt.md)、[精确命令](financial/commands.json) |
| 固定候选与历史基线的分层质量比较 | denominator 4，executed 4，pass 4，block/review 0 | [质量报告](quality/report.md)、[逐题证据](quality/decision.json) |

共 **7 条共享接口测试**，均 exit 0；没有把 CLI 命令数或质量样本数加进测试套件分母，也没有把历史全套结果重记为本轮新运行。

调度路径保留 624 字节报告及其 SHA `f131f8a3aed99c9da8ba9be8a8c099ea35d8a3d2a048f101be10bb503f619c8d`、model/tool `3/2` 和三张票据。只有一次假中继接收，状态仍为 `relay_accepted`、`delivered:false`。本轮终止窗口是报告已落库、队列尚未结算；中继发送后未知窗口引用未改业务实现的原独立验收。

两条 fallback 路径保留原模型的六次请求、六张原票据与 model/tool `6/5`，备用模型 POST 为零，两次冷读不增加请求。源码复核发现 `.25` 改动会改变快照中的 `parserWorkerSha256`，因此不能用旧 `.24 + .23` 回执直接替代最终组合实跑。上表这两例是在最终 `04e3f570…` 上重新执行的，详细判断保留在 [来源复核](composition-source-review.json)。

财报使用受许可的 Orion 合成两期：一份走现有受控 acquire，一份走既有 `.20` material import；两指标、一次比较和一张图共用数据。收入 1000 → 1200 USD million，差额 200、增长 20%。dataset 摘要 `22c9cc616da6996c0b17002ea24e1862c60c914db419988bb269101b547f70a1`，manifest 摘要 `75f8bc6abab89379f0a528c24142fd961c8896d7ca6ccfc6e12b1047eb4d048e`。guarded 新进程离线重算不调用网络或解析器；该 guard 是验收插桩，不是操作系统网络隔离。

## 精确重建与可运行命令

[assemble.py](assemble.py) 从已公开的固定 WIP 对象、保存在 `.24` 的解析补丁和稳定 main 重建组合。已在独立临时 index 实际重建，得到相同 tree 和本地 commit；[回执](assembly-verification.json) 中 ref updates、remote mutations 均为零。脚本不 fetch、不覆盖已有目录、不移动 ref；可选 `--worktree` 仅创建新的 detached checkout。

```sh
# TASK_REPO 是已 fetch 上表 WIP 的现有仓；其余路径均为独立新目录。
python /path/to/this/evidence/assemble.py \
  --repository "$TASK_REPO" --worktree "$TASK_COMPOSED"
cd "$TASK_COMPOSED"
npm ci --ignore-scripts
"$NODE_BIN" scripts/build.mjs

"$NODE_BIN" --test --test-reporter=tap --test-concurrency=1 \
  --test-name-pattern='Deep Project follows|public CLI cold start' \
  test/research-recovery-project.test.mjs

V124_NODE="$NODE_BIN" V124_PG_BIN="$PG_BIN" V124_PORT=55434 \
  bash scripts/acceptance/v124-postgres.sh \
  --test-name-pattern='ordinary schema v1|public Project CLI' \
  test/research-recovery-postgres.test.mjs

V127_NODE="$NODE_BIN" V127_PG_BIN="$PG_BIN" V127_PORT=55437 \
  bash scripts/acceptance/v127-project-postgres.sh

V124_NODE="$NODE_BIN" V124_PG_BIN="$PG_BIN" V124_PORT=55438 \
  bash scripts/acceptance/v124-postgres.sh \
  test/research-recovery-fallback-composition.test.mjs

"$NODE_BIN" /path/to/this/evidence/financial/run-packaged-financial.mjs \
  "$TASK_FINANCIAL_DATA" "$TASK_COMPOSED"
```

质量入口为 `node dist/src/release-quality/cli.mjs`。历史基线固定在 `bb6649f7f788eabe4220e4e893e89d211b20b4ef`；先在独立 checkout 用原 build 命令构建，再以同一预先固定 policy 进行两边 capture 和 lock，使用各次实际返回的 lock ID 进行 evaluate。完整已执行 argv/cwd/exit 在 [quality/composition-commands.json](quality/composition-commands.json)，两个 capture/lock 摘要在同目录。

本次 baseline lock 为 `quality-lock:88117abe8997563b4c1300a110b62a8dedf4d06aed50bc9ba9fe0ea4c9bac6d3`，candidate lock 为 `quality-lock:bf55b89fda48017e6631b2fb40ce8cc6b80b28429be2f87df6f18fc58ef0160b`。判定为 `quality-decision:5788dbb2b986d803c4b3162246d1bf24165ac1d3ac8e00c0cae9060ffd6ac055`。

逐题证据中的 `baseline:inputs/*` 与 `candidate:inputs/*` 对应 `quality/baseline/inputs/` 和 `quality/candidate/inputs/`；共同 cohort/policy 在 `quality/inputs/`。这里保存公开输入、逐题证据和摘要，完整锁定的 build/artifact 目录是独立执行产物，不把这个证据子集冒充可直接 `verify --lock` 的完整锁包。重新 capture 会产生新的运行时间和 lock ID；同一完整锁包重复 evaluate 才是字节复现边界。

## 远端及来源核对

[首次远端回读](remote-readback-first.json) 记录五条固定 ref/tree 和 17 个完整 blob；其中 `.24` 明确是修正前检查点。[最终 `.24` 回读](remote-readback-v124-final.json) 另核当前 ref/tree 与权限实现、最终回执、解析补丁四个完整 blob，全部逐字节相同。承载本目录的 `.28` 证据提交在推送后再独立回读，最终 SHA 由交付消息给出，避免将尚未写出的提交自称已校验。

来源复核证明：相对 main 的 162 个路径等于固定输入的并集；161 个直接匹配其原 blob。唯一共同修改的 `research-project.mjs` 是 `.24/.25` 的 19 段不重叠接线，重组后逐字节一致。main 中 1452 个未改路径保留。产品文件由其所属候选维护，组合没有添加第二套 Session、Admission、下载器或调度引擎。

## 尚未验证及合并门槛

| 候选 | 仍需明确保留的边界 | 合并到最终发布制品时必须验证的一件事 |
| --- | --- | --- |
| .24 | 实网 provider、生产角色/迁移、私有 GUI；当前 profile 不支持的分段组合 | 在发布制品的真实 Session/Admission 角色上终止 worker 后冷启，核对原段字节/序号、未知票据和旧扣账 |
| .25 | 本轮原生公开下载仍遇到 `WEB_DNS_UNAVAILABLE` / `WEB_PLATFORM_DNS_INVALID`；无 OCR 或会计含义自动认证 | 最终 `.20/.21` 接线上的原页 identity、original-read outcome 与报告/图 receipt 绑定相同原字节 |
| .26 | 私有宿主身份认证、实际账户/账本与私有 GUI；不声明已迁移持仓库到 PG | 发布宿主将可信身份映射到 owner scope，游客/跨账户拒绝且历史快照与金额对账保持 |
| .27 | 生产单一唤醒 owner、真实中继/收件、私有宿主鉴权 | 最终部署装配仅有一个调度唤醒 owner，重复 tick/重启收敛且 accepted 仍不表示收件 |
| .28 | 真实金融语义质量、任意私有 cohort、隐藏训练污染、上线 | 以发布 owner 的实际候选制品和代表性冻结基线重跑判定，保留全部题目分母和原始证据 |

`.25` 的四份正式披露与原 14 例、`.26` 的原 18 例、`.28` 的原 12 例均继续作为历史固定证据；本轮只增加已明确列出的新验收。公开附件只有合成数据、协议、命令和摘要，没有实际持仓、账号、原始私有文件、正式 PDF 原件、凭据或运行数据库。所有 pass 都仅是已声明范围的资格结果；`semanticQuality:unreviewed`、`automaticRelease:false` 保留。

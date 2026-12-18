# Contributing / 开发约定

## First contribution / 第一次贡献

Pick an [open good first issue](https://github.com/hpoenixf/fundlix/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22).
Check the comments and linked PRs before starting. The issue defines the change; the checks below
are examples, not a list of unclaimed tasks.

先从上面的列表选一项，查看讨论和关联 PR，避免重复工作。改动范围看具体 Issue，下面的示例不代表任务还没人做。

### Link your pull request / 关联 PR

Every Fundlix issue has a shorthand based on its GitHub issue number: issue #123 is `FLX-123`. It is an alias, not a second numbering system. If useful, title the PR `FLX-123: short summary`.

For ordinary, non-starter issues, you can open a PR directly without claiming first. Use a plain reference such as `Refs #123` for partial work. Use `Closes #123` or manually link in **Development** only if merging into the default branch fully completes the issue: [both methods close the issue on merge](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/linking-a-pull-request-to-an-issue#about-linked-issues-and-pull-requests). A direct PR is reviewed normally; opening one does not reserve the issue. Starter issues still use the claiming process below, and previously opened unsolicited PRs are reviewed manually.

每个 Fundlix Issue 的别名由 GitHub 编号直接决定：#123 就是 `FLX-123`，没有第二套编号。PR 标题可用 `FLX-123: 简述`。普通任务无需先认领，可以直接开 PR。部分完成只写普通引用 `Refs #123`。只有 PR 合入默认分支即可完整解决时，才写 `Closes #123` 或在 **Development** 区手动关联；两种正式关联都会在合并时关闭 Issue。先开 PR 不代表已认领；新人任务仍按下文流程，已经提交的未认领 PR 继续人工评审。

### Claim a starter issue / 认领新人任务

[Contributor checklist / 贡献提醒速查](docs/contributor-checklist.md) covers what to do if a claim has no reply or overlaps other work.

Read the **Claiming** block at the top of each new starter issue before starting work, even if you use an AI tool to help. In the first 48 hours, a marked easy or intermediate issue is reserved for contributors with no previously merged Fundlix PR. Comment to claim; wait for maintainer confirmation, and hold at most one active claim at a time. After the stated deadline, an unclaimed issue opens to everyone. Starter feature tasks are open to everyone immediately. Existing claims and older issues are not changed. The same rules apply whether you work manually or with AI assistance; an already submitted PR is reviewed, not automatically rejected.

To request review, post a standalone `/claim` on a qualifying issue. The intake workflow records the request in its Actions summary and may mark the issue with the existing `claim: review` label. It does not expire claims. The issue discussion and maintainer confirmation remain authoritative. A lone, eligible `/claim` can be assigned and answered automatically for either an opted-in **Build** issue (`good first issue` + `claim:auto`) or a newcomer-priority issue (`good first issue` + `first-time-priority`) when GitHub reports no previously merged Fundlix PR for the claimant. Prior merges, incomplete history, and overlapping work go to a maintainer. Once priority expires, returning contributors can still be approved by a maintainer. Before opting in, maintainers must reconcile existing prose-only claims into current assignments and ensure the issue has the canonical Build header. An unacknowledged request remains visible in its original comment; reassess it in the manual audit, not by reposting.

请在符合条件的 Issue 单独留言 `/claim`。通常只在 Actions 摘要登记；自动分配并回复「可以开发」适用于两类标有 `good first issue` 的任务：明确启用 `claim:auto` 的标准 **Build** 题，以及带 `first-time-priority`、且 GitHub 查不到申请人有已合并 Fundlix PR 的新人优先题。历史认领、查询不完整或有人竞争仍由维护者复核；优先期结束后，老贡献者也可由维护者确认。启用前需将仍有效的历史文字认领核对到实际分配。GitHub 工作流按仓库串行处理；队列满或请求未收到回复时，原 Issue 留言仍是依据，由每小时巡检或维护者补看，不必重复发。

A confirmed claim expires after 72 hours without a linked PR or substantive progress in the issue. A meaningful progress update renews that window; an open linked PR keeps the claim active while it is being reviewed. An expired claim reopens the task, not an already submitted PR.

先读新 Issue 首部的 **Claiming / 认领**。标记的简单或中等题前 48 小时优先未在 Fundlix 合过 PR 的贡献者；留言并等维护者确认，每人同时保留一项认领。到期还没人认领才对所有人开放。实际功能题从发布起对所有人开放。不追溯旧题和已有认领，也不以是否使用 AI 为判断依据。确认认领后，若 72 小时没有关联 PR 或可核对的进展，名额释放；有实质更新重新计时，已提交且在审的 PR 不受影响。

Each new issue starts with one of two task-type lines:

- **AI-friendly maintenance / 欢迎 AI 辅助的维护任务**: documentation, formatting, offline tests, or a bounded validator. AI-assisted submissions are welcome; include evidence.
- **Build / 实际功能**: a small real workflow, domain rule, or user interaction that can be tried independently. Everyone may participate; describe the user scenario and how it was validated.

**PR checklist / 提交检查**: link the issue and (for starter tasks) current claim, state the behavior and scope, give the exact verification command and pass/fail result, and mention what was not exercised. A bug fix should show a failing reproduction on the prior code and a passing result after it when applicable; an enhancement should show a working user path and at least one deliberate negative case. Run the repository's applicable format, lint, and CI checks. Do not weaken existing checks or claim untested Windows, provider, or production behavior. The bar is the same with or without AI assistance.

Maintainers: use the [starter issue template](.github/maintainer-good-first-issue.md) so the deadline and scope are visible in the issue itself.

From a fresh checkout, use Node 26.11.1 (the CI version). Install once at the repository root:
在新检出的仓库根目录安装一次锁定依赖：

```sh
npm ci --ignore-scripts --no-audit --no-fund
```

Run **one** matching check before and after your change. These checks use local fixtures only:
no API key, database, mailbox or Workspace build. 改动前后各跑一次对应命令，无需密钥、数据库、邮箱或构建工作台。

| Check / 检查项 | Command / 命令 |
| --- | --- |
| Missing delivery receipt / 回执缺失 | `node --test --test-name-pattern="^service retains" test/schedule-delivery-adapter-contract.test.mjs` |
| ETF overlap / 持仓重叠度 | `node --test test/etf-compare.test.mjs` |
| Null tool call ID / 流式调用 ID 为空 | `node --test --test-name-pattern="^null " test/stream-null-continuation.test.mjs` |

After the install above, use the repository's pinned Prettier to check only the Node test file you changed.
A formatting pass doesn't replace the behavior test. Run both commands with your file's path.
按上面的步骤安装依赖后，用仓库锁定的 Prettier 只检查你改动的 Node 测试文件。
格式检查通过不能替代行为测试。将下面两条命令中的路径换成你改动的文件，分别运行。

```sh
node node_modules/prettier/bin/prettier.cjs --check test/readme-release-check.test.mjs
node --test test/readme-release-check.test.mjs
```

Check that the intended test actually ran, with no failures or skips. Link the issue in your PR,
describe the behavior covered, and include the command and result. Never paste secrets or private data.
确认目标用例确实执行且无失败、无跳过。PR 请关联 Issue，写清验证的行为、命令和结果，不贴密钥或私人数据。

## Source layout and entry points / 源码与入口

- Keep `npm run agent` (`src/agent/cli.mjs`) independent of product code. `npm run workspace` (`src/gui-cli.mjs`) starts the research product. On Ubuntu CI, verify both with `node scripts/ci/quickstart-smoke.mjs` after a clean build. Windows contributors: use the direct offline check below instead of the CI wrapper.
- Put native TypeScript in its owner directory, not directly in `src/`. For example, follow `src/conversation/turn-index.mts` for history and `src/research-project/budget-policy.mts` for research accounting. Import the owner directly inside the project.
- Keep documented commands and the public `src/composition/runtime.mts` and `src/session/owner.mts` entry points. Before retiring any forwarding file check scripts, manifests, dynamic loads, tests and the built package, not just static imports. Do not add forwarding files for unsupported internal paths.
- Run `npm run build` after install and before running Workspace, account/guest browser tests, or `npm test`. Browser TypeScript lives in `src/`; the pinned build writes and verifies browser modules in `dist/browser/`. An unpacked release already contains these artifacts and does not run the compiler.
- Run `npm run lint`, `npm run typecheck` and the relevant tests. ESLint parses native `.mts` using the TypeScript parser; strict `tsc` continues to check type and name resolution. `@types/node` is a development dependency: revisit it when code needs newer Node API declarations. Supported runtime versions are defined by `engines.node` and verified separately by Quickstart.

纯 Agent CLI 不加载投研业务；工作台是完整产品入口。原生 TypeScript 实现放进职责目录，项目内直接引用实现。保留公开命令、Runtime 和 Session 入口。删除转发文件前，除静态导入外还应检查脚本、清单、动态加载、测试和发布包。干净构建后验证两个入口。

### Windows offline CLI check / Windows 离线 CLI 检查

After the locked dependency install and `npm run build` above, run this from the repository root in Windows:

```bat
npm.cmd run --silent agent -- --case document-compare
```

This runs the synthetic document comparison locally without a key or external model. The Ubuntu CI smoke script uses `execFileSync` to spawn `npm`, not Windows' `npm.cmd`; use the direct command instead. This is an offline CLI check, not a claim of Windows Workspace support.

Windows 读者完成锁定依赖安装和构建后，可直接运行上述离线 CLI 检查；不要把 Ubuntu CI 包装脚本当成 Windows 上手步骤。这不是 Windows 工作台支持承诺。

## Contract-changing migrations / 跨层迁移验收

Use the following checklist in the existing OpenSpec change only when an execution owner, durable write path, evidence contract, external side effect, or client lifecycle protocol moves. Ordinary feature work and behavior-preserving file moves do not require a separate form.

- **Proposal or design:** name the one responsibility moving in this batch and the user-observable promises that stay unchanged. If a promise changes, state and version it as a contract change.
- **Design:** state who accepts new work and who finishes in-flight work. A shadow path must not perform real tool side effects or commit results. If an active task must move, define its ownership transfer and how stale writes are rejected.
- **Tasks and evidence:** record a fixed baseline and candidate, the inputs and permissions held constant, and observed results for the applicable failure cases. Check original artifact readback, reconnect without a new run, and committed work with a missing acknowledgment. Add cancellation and unknown external-effect cases when those boundaries change. Do not act on an unknown result as if it failed.
- **Cutover and exit:** set a stop condition, a rollback route for new work, and an explicit drain or handoff for accepted work. Do not rewind committed outcomes. Retire the old path only after the remaining work has an owner and original artifacts remain readable.

执行者、持久写入路径、证据契约、外部副作用或端的生命周期协议跨层迁移时，在现有 OpenSpec 变更里按需补充四项；普通功能改动、纯文件移动不用增加表单：

- **Proposal / Design：**这批只移哪项职责，哪些用户可见承诺不变；承诺真要变，就按契约变更单独说明与版本化。
- **Design：**写清新单谁接、在途谁收。影子路径只比较，不产生真实工具副作用或提交结果。必须移交在途任务时，明确所有权如何转移、旧执行者的迟到写入如何拒绝。
- **Tasks / Evidence：**固定基线、候选、输入和授权；记录原成果回读、重连不新建 Run、提交后应答丢失等适用用例的实际结果。涉及取消或未知外部结果时补测，不把未知当失败来重试。
- **切换 / 退出：**写清停线条件、新单回退路径和已接纳任务的收尾方式。已提交的事实不倒带；旧路径退役前，剩余任务有归属，历史成果可回读。

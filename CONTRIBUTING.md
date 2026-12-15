# Contributing / 开发约定

## Source layout and entry points / 源码与入口

- Keep `npm run agent` (`src/agent/cli.mjs`) independent of product code. `npm run workspace` (`src/gui-cli.mjs`) starts the research product. Verify both with `node scripts/ci/quickstart-smoke.mjs` after a clean build.
- Put native TypeScript in its owner directory, not directly in `src/`. For example, follow `src/conversation/turn-index.mts` for history and `src/research-project/budget-policy.mts` for research accounting. Import the owner directly inside the project.
- Keep documented commands and the public `src/composition/runtime.mts` and `src/session/owner.mts` entry points. Before retiring any forwarding file check scripts, manifests, dynamic loads, tests and the built package, not just static imports. Do not add forwarding files for unsupported internal paths.
- Run `npm run build` after install and before running Workspace, account/guest browser tests, or `npm test`. Browser TypeScript lives in `src/`; the pinned build writes and verifies browser modules in `dist/browser/`. An unpacked release already contains these artifacts and does not run the compiler.
- Run `npm run lint`, `npm run typecheck` and the relevant tests. ESLint parses native `.mts` using the TypeScript parser; strict `tsc` continues to check type and name resolution. `@types/node` is a development dependency: revisit it when code needs newer Node API declarations. Supported runtime versions are defined by `engines.node` and verified separately by Quickstart.

纯 Agent CLI 不加载投研业务；工作台是完整产品入口。原生 TypeScript 实现放进职责目录，项目内直接引用实现。保留公开命令、Runtime 和 Session 入口。删除转发文件前，除静态导入外还应检查脚本、清单、动态加载、测试和发布包。干净构建后验证两个入口。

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

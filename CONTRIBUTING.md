# Contributing / 开发约定

## Source layout and entry points / 源码与入口

- Keep `npm run agent` (`src/agent/cli.mjs`) independent of product code. `npm run workspace` (`src/gui-cli.mjs`) starts the research product. Verify both with `node scripts/ci/quickstart-smoke.mjs` after a clean build.
- Put native TypeScript in its owner directory, not directly in `src/`. For example, follow `src/conversation/turn-index.mts` for history and `src/research-project/budget-policy.mts` for research accounting. Import the owner directly inside the project.
- Keep documented commands and the public `src/composition/runtime.mts` and `src/session/owner.mts` entry points. Before retiring any forwarding file check scripts, manifests, dynamic loads, tests and the built package, not just static imports. Do not add forwarding files for unsupported internal paths.
- Run `npm run build` after install and before running Workspace, account/guest browser tests, or `npm test`. Browser TypeScript lives in `src/`; the pinned build writes and verifies browser modules in `dist/browser/`. An unpacked release already contains these artifacts and does not run the compiler.
- Run `npm run lint`, `npm run typecheck` and the relevant tests. ESLint parses native `.mts` using the TypeScript parser; strict `tsc` continues to check type and name resolution. `@types/node` is a development dependency: revisit it when code needs newer Node API declarations. Supported runtime versions are defined by `engines.node` and verified separately by Quickstart.

纯 Agent CLI 不加载投研业务；工作台是完整产品入口。原生 TypeScript 实现放进职责目录，项目内直接引用实现。保留公开命令、Runtime 和 Session 入口。删除转发文件前，除静态导入外还应检查脚本、清单、动态加载、测试和发布包。干净构建后验证两个入口。

# Contributing / 开发约定

## Runtime and Session module layout

- Put new Runtime implementation modules under `src/runtime/` and new Session implementation modules under `src/session/`. Do not add more top-level implementation files to `src/` when splitting these owners. Keep the existing public `src/runtime.mjs` and `src/session.mjs` entry points.
- Keep a previously shipped path importable when moving its implementation. Prefer a thin ESM re-export at that path, and point first-party imports at the implementation inside the owner directory. Test both paths without adding a second implementation.
- Run `npm run lint`, `npm run typecheck` and the relevant tests. ESLint parses native `.mts` using the TypeScript parser; strict `tsc` continues to check type and name resolution. `@types/node` is a development dependency: revisit it when code needs newer Node API declarations. Supported runtime versions are defined by `engines.node` and verified separately by Quickstart.

新增 Runtime / Session 实现放入各自的 `src/runtime/` / `src/session/`，不再向 `src/` 根目录堆子模块。迁移已对外提供的路径时保留薄转发和兼容测试；项目内引用指向职责目录。开发类型包不代表运行环境支持范围。

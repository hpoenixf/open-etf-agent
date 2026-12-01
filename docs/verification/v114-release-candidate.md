# v1.0.14 candidate / 候选版本验证范围

- [Candidate PR #92](https://github.com/hpoenixf/open-etf-agent/pull/92): read a local holdings snapshot, calculate allocation and dated look-through, and use a host-injected read-only owner adapter. This scope contains no live provider routing, hosted GUI, or real account data.
- Executable after build: `node dist/scripts/owner-portfolio-preview.mjs /absolute/holdings.json [--composition /absolute/composition.json]`. The caller keeps both inputs outside this repository. The command does not send them to a model.
- [Implementation-only Verify](https://github.com/hpoenixf/open-etf-agent/actions/runs/46674743251) passed for the fixed code in the initial candidate. That receipt is not the release package, final CI, or live hosted acceptance.
- Node 26.11.1 with locked dependencies: documentation check, build and extracted archive CLI smoke passed using a synthetic statement. No deployed service or real holdings were used.
- 本版仅提供本地持仓汇总、带披露日期的穿透和由宿主注入的只读接口；不包含私有 GUI、真实持仓或模型调用。构建命令与上方一致，输入由用户在仓库外自行准备。

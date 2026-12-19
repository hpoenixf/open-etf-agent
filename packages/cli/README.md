# Fundlix CLI · v1.7 preview / 开发预览

Build from the Fundlix checkout. The npm package is not released yet.
从 Fundlix 源码目录构建。当前仅供本地试用，尚未发布到 npm。

```sh
npm ci --ignore-scripts
node packages/cli/check.mjs
```

The check prints a temporary directory. Open it to inspect the tarball, installed
versions in `install.json`, and the exact report cited in
`openspec/changes/cli/evidence.md`. Installation uses npm. The sample needs
no key, model, database or remote data. Run these commands in that directory.

检查脚本会打印临时目录。进入该目录后可查看安装版本、候选包和证据记录。
安装需要访问 npm，示例使用合成数据，无需密钥或数据库。

```sh
export PATH="$PWD/node_modules/.bin:$PATH"
fundlix doctor
fundlix demo
fundlix data > sample.json
id=$(node -p 'require("./sample.json").runId')
fundlix read "$id"
fundlix export "$id" nav 1 1 > nav.json
fundlix-eval evaluate cases.json nav.json nav-scores
agent-engineering-suite evidence lint --change cli --stage apply
```

`data [FILE]` selects an observation from local Fundlix Data input. Omit FILE
for the synthetic example. `read` and `export` use observation IDs relative to
the current directory. Export takes a case ID, case version and rubric version.
The Eval file contains only the answer fields. Keep the Run ID and original
report alongside it. Suite checks the original smoke run's files, not the
accuracy of the answer or the later manual run.

`data [FILE]` 读取本地数据，省略文件时使用合成样例。原始记录保存在当前目录的
`runs/<id>/report.json`。导出时依次传入题号、题目版本、评分规则版本。
请另存 Run ID 和原始记录。Suite 核对脚本首次运行留下的文件，手工重跑
产生的记录另存。结构检查无法判断答案是否正确。

Use `fundlix research --help` for the existing Research CLI, including
the separate opt-in Eval batch handoff. Provider calls require explicit
authorization. 真实研究沿用已有授权和费用控制。批次交接与上述离线评分分开。

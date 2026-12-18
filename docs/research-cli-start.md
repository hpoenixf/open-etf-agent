# Fundlix: offline or live CLI

## 快速开始

**离线试用，不用 Key：** `npm run agent -- --case document-compare` 运行内置案例。旧的演示 `--live` 仍然拒绝真实请求。

**发一个真实问题：** 先用已获授权的 OpenAI 账户，通过现有环境配置或密钥管理器提供 `ETF_OPENAI_API_KEY`。不要把 Key 贴进题目、命令参数、配置或 Git。请选择当前 API Project 有权访问的模型。公开示例固定为 [GPT-5.4 mini 的 Responses 快照](https://developers.openai.com/api/docs/models/gpt-5.4-mini)；公开文档不保证你的 Key 有权限。如果使用 PostgreSQL，请沿用[已有配置](hosted-project-postgres.md)。

```sh
npm run research -- project init --project ./runs/real-cli --config fixtures/research-cli-live-public-model.json
printf '%s\n' '用一句话说说假设与结论有什么区别。' > question.txt
npm run research -- run ask --project ./runs/real-cli --run live-first --question question.txt \
  --approve-provider --approve-data --approve-cost
```

如果要自定义，复制示例 JSON 到自己的配置目录，不写 Key。允许的两组配置是：

| 项目类型 | `openAIResponsesProfile` | `gateway.model` |
| --- | --- | --- |
| 公开快照（新建项目显式选用） | `text-only-pinned@1` | `gpt-5.4-mini-2026-03-17` |
| 原有 Terra 入口 | `text-only@1` | `gpt-6.1-terra` |

保留官方 Responses 地址与 `ETF_OPENAI_API_KEY` 变量名。最稳妥的是在 [OpenAI Platform](https://platform.openai.com/) 选中同一个 API Project，确认它有此快照的权限；文档列出模型与当前账户能调用是两回事。若服务商拒绝，先查看并保留原 Run，不会退回别的模型。固定快照必须与响应的模型 ID 完全一致，不能改成短别名。

项目只初始化一次。三个参数分别同意使用配置中的提供方、发出这道题以及最多一次受限模型请求。不传 PDF、不启工具、不回落到假答案；用量没返回就视为未知，不记成零。失败或超时后别换 ID 重试同一问，先用 `run inspect` 和 `run report` 查看原 Run（不调用模型）。

**部署归档：** 解包后用相同的 `npm run agent` 和 `npm run research` 命令，不需要源代码目录。上例配置路径改用 `dist/fixtures/research-cli-live-public-model.json`。评测回放 `npm run eval` 只在源码检出中使用。

## English

`npm run agent -- --case document-compare` uses a fixture and needs no key. The commands above use one explicit [GPT-5.4 mini Responses snapshot](https://developers.openai.com/api/docs/models/gpt-5.4-mini) on a new text-only Project. Use the exact model from the table; choose it only if the same provider project/key can access it. The existing Terra profile is unchanged. Use your own authorized `ETF_OPENAI_API_KEY` through the environment or a secret manager, not in a question, argument, configuration file or Git. The three flags explicitly authorize the provider, the question data and one bounded request. A failed or ambiguous request never falls back to a fixture. Inspect or reopen the same Run instead of submitting it again. The existing explicit `run submit` / `run work` workflow is unchanged.

**Deployment archive:** use the same `npm run agent` and `npm run research` commands from the unpacked directory. The example config path is `dist/fixtures/research-cli-live-public-model.json`. Evaluation replay (`npm run eval`) is source-checkout only.

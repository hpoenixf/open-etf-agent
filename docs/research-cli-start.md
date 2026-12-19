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

| 项目类型                       | `openAIResponsesProfile` | `gateway.model`           |
| ------------------------------ | ------------------------ | ------------------------- |
| 公开快照（新建项目显式选用）   | `text-only-pinned@1`     | `gpt-5.4-mini-2026-03-17` |
| Astra 验收（新建项目显式选用） | `text-only-astra@1`      | `gpt-6.3-astra`           |

Astra 使用官方模型 ID，不声称锁定不可变快照；使用 `fixtures/research-cli-live-astra.json`，要求现有获授权的 API 项目本身有模型权限。CLI 校验响应的模型 ID 与该路线一致，不能使用 Terra 或其他模型替代。
| 原有 Terra 入口 | `text-only@1` | `gpt-6.1-terra` |

保留官方 Responses 地址与 `ETF_OPENAI_API_KEY` 变量名。最稳妥的是在 [OpenAI Platform](https://platform.openai.com/) 选中同一个 API Project，确认它有此快照的权限；文档列出模型与当前账户能调用是两回事。若服务商拒绝，先查看并保留原 Run，不会退回别的模型。固定快照必须与响应的模型 ID 完全一致，不能改成短别名。

项目只初始化一次。三个参数分别同意使用配置中的提供方、发出这道题以及最多一次受限模型请求。不传 PDF、不启工具、不回落到假答案；用量没返回就视为未知，不记成零。失败或超时后别换 ID 重试同一问，先用 `run inspect` 和 `run report` 查看原 Run（不调用模型）。

## English

`npm run agent -- --case document-compare` uses a fixture and needs no key. The commands above use one explicit [GPT-5.4 mini Responses snapshot](https://developers.openai.com/api/docs/models/gpt-5.4-mini) on a new text-only Project. Use the exact model from the table; choose it only if the same provider project/key can access it. The existing Terra profile is unchanged. Use your own authorized `ETF_OPENAI_API_KEY` through the environment or a secret manager, not in a question, argument, configuration file or Git. The three flags explicitly authorize the provider, the question data and one bounded request. A failed or ambiguous request never falls back to a fixture. Inspect or reopen the same Run instead of submitting it again. The existing explicit `run submit` / `run work` workflow is unchanged.

### 原答发布后自动交给 Fundlix Eval（可选）

在 [Fundlix Eval](https://github.com/hpoenixf/fundlix-eval) 中先为新的十题建立私有 v2 批次，并在独立终端运行 `node integrations/observe.mjs watch "$batch"`。使用清单中的 Run ID 与对应题面文件，在原来的 `run ask` 或 `run work` 命令末尾加 `--eval-batch "$batch"`。一旦有已发布原答，CLI 会原子写入清单对应的位置，由 Eval 单独评分；不等待评分，也不查用量。不要把报告目录提交到 Git。

已经运行过的题不要重新提问。用下面的只读命令补交同一 Run 的原答：

```sh
npm run research -- run report --project "$project" --run "$run" --eval-batch "$batch"
```

目录须属于当前操作者且仅限本人访问，Run 和实际题面必须与发题前的清单一致。如转交失败，CLI 原答及其状态不变，原因写入 stderr。本入口不会启用在线 Judge。

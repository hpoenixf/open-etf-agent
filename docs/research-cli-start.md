# Fundlix: offline or live CLI

## 快速开始

**离线试用，不用 Key：** `npm run agent -- --case document-compare` 运行内置案例。旧的演示 `--live` 仍然拒绝真实请求。

**发一个真实问题：** 先用已获授权的 OpenAI 账户，通过现有环境配置或密钥管理器提供 `ETF_OPENAI_API_KEY`。不要把 Key 贴进题目、命令参数、配置或 Git。账户要能使用配置中的模型。如果使用 PostgreSQL，请沿用[已有配置](hosted-project-postgres.md)。

```sh
npm run research -- project init --project ./runs/real-cli --config fixtures/research-cli-live-text.json
printf '%s\n' '用一句话说说假设与结论有什么区别。' > question.txt
npm run research -- run ask --project ./runs/real-cli --run live-first --question question.txt \
  --approve-provider --approve-data --approve-cost
```

项目只初始化一次。三个参数分别同意使用配置中的提供方、发出这道题以及最多一次受限模型请求。不传 PDF、不启工具、不回落到假答案；用量没返回就视为未知，不记成零。失败或超时后别换 ID 重试同一问，先用 `run inspect` 和 `run report` 查看原 Run（不调用模型）。

## English

`npm run agent -- --case document-compare` uses a fixture and needs no key. The commands above initialize a separate real Project once, then submit and execute one new text-only Run. Use your own authorized `ETF_OPENAI_API_KEY` through the environment or a secret manager, not in a question, argument, configuration file or Git. The three flags explicitly authorize the provider, the question data and one bounded request. A failed or ambiguous request never falls back to a fixture. Inspect or reopen the same Run instead of submitting it again. The existing explicit `run submit` / `run work` workflow is unchanged.

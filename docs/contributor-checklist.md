# Contribute to Fundlix / Fundlix 贡献提醒

[English](#checklist-en) · [简体中文](#checklist-zh) · [Full contribution guide / 完整规则](../CONTRIBUTING.md)

<a id="checklist-en"></a>

## Before you start

- Search for the existing issue first. Read its latest comments and check the assignee, the Development panel and any draft PR. If someone is already working on it, ask whether a separate slice would help, rather than duplicating the patch.
- For a starter issue, read its **Claiming** block, then post `/claim` on its own if you are eligible. Wait for an assignment and confirmation. Some easy or intermediate issues reserve the first 48 hours for first-time contributors; Build issues open to everyone from publication. An eligible opt-in Build issue may get a bot reply. If there is no reply, leave the original request in place for a maintainer to pick up; please don't repost it.
- For a non-starter issue, you can open a PR directly. For larger changes, share the intended scope on the issue first. Existing unclaimed PRs are reviewed by a maintainer, not automatically rejected.

## Before you open a PR

- With an issue, an optional title is `FLX-123: Short summary`. The `123` is the existing GitHub issue number, not an extra identifier you need to request.
- Put `Refs #123` in the PR description for partial work; don't link the issue in **Development**. Reserve `Closes #123` or a manual **Development** link for a PR that completes the issue on merge into the default branch. Both close the issue. Use a draft PR when asking for early feedback.
- Include how to reproduce or try the change, the exact test command, its result, and what was not tested. Prefer small, synthetic fixtures; never paste credentials, private holdings or unsanitized logs. The same review standard applies to AI-assisted work.

<a id="checklist-zh"></a>

## 动手前

- 先搜已有 Issue，再看最新留言、负责人、Development 区和草稿 PR。发现有人在做，可以问有无能独立接手的部分，不必再写一份相同改动。
- 新人任务先看 **Claiming / 认领**。符合条件就单独留言 `/claim`，等分配和确认。标记的简单、中等题前 48 小时优先首次贡献者；实际功能题发布即对所有人开放。符合条件且维护者开启自动认领的功能题可能由 Bot 回复。没收到回复时保留原留言，维护者会补看，不用刷第二次。
- 普通任务可直接提 PR；改动较大时，先在 Issue 留言说明范围。已经提交但未先认领的 PR 不会被自动拒绝，维护者会人工看。

## 提 PR 前

- 有关联 Issue 时，PR 标题可写 `FLX-123: 简述`。`123` 就是原 GitHub Issue 编号，不需要另行申请编号。
- 部分完成只在 PR 正文写 `Refs #123`，不要通过 **Development** 手动关联。合入默认分支即可完整解决时，才用 `Closes #123` 或在 **Development** 区关联，两种都会关闭 Issue。想早点听反馈，可以开 Draft PR。
- 贴上怎么复现或试用、运行了什么命令、结果如何、还有什么没测。优先用小型合成样本，别贴密钥、真实持仓或未脱敏日志。用 AI 辅助的改动也按同样标准评审。

Adapted from [Apache Kafka’s contribution guide](https://cwiki.apache.org/confluence/spaces/KAFKA/pages/59689925/Contributing+Code+Changes): check for existing work, carry the issue identifier into review, and resolve the issue after merge. Fundlix uses GitHub Issues, not a separate tracker. / 借鉴 Kafka 的查重、编号和合入后结单做法；Fundlix 不另建工单系统。

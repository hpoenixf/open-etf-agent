# v1.0.25 独立候选交接

分支：`wip/main-agent-v125-financial-report`。验收先冻结于 `v125-acceptance.md`。功能与隔离验收完成；不是已上线版本。最终远端 SHA 由主 Agent 推送回执给出；本文件不自称是 main 或 Release。

## 2026-12-03 继续验收

已将稳定 main `4f4b479279faed343520117fd4adef85d4c8119d` 的 `.16–.18` 依赖变化应用到本 WIP，解决了唯一 `research-cli` 冲突，同时保留 action draft 与 `.20/.21` 入口。财报产品模块、transport 和 parser 字节未改。

此前没有执行过的 `acquire` 成功路径现有独立两项真实 CLI 进程验收，复用既有合成网络接缝及原 transport/parser；direct 与 platform 两个 profile、报告/图同数据、离线复算、零请求重复读取和三类拒绝均通过，14 个报告包成员逐字节一致。构建与 packaged help 也通过。命令：`node --test --test-reporter=tap --test-concurrency=1 test/financial-report-acquire.test.mjs`。固定范围、原生失败与新回执见 `v125-20261203-acquisition.md`、`.json`、`.tap`。

本轮固定 Apple 原件的两条原生网络路径各尝试一次仍受 DNS 相关校验阻塞，没有重新取得四份官方原件。以下 2026-12-02 的正式披露和 14 例结果保留为历史证据，不累计为本轮新验收；合成网络通过不等于公开原生下载成功。

## 已交付

- 14 个 CLI 命令覆盖公告选择、三种显式原件接入、检索、物理页读取、指标锁定、报告、验证、离线复算及递归追溯。模块均为独立新增，既有 `.20/.21` 依赖按原提交锁定复用。
- 一个数据集驱动指标、金额尺度转换、会计调整、跨期比较、图规范、实际 SVG 和 HTML/Markdown 报告。报告数字能回到相应原件的物理页；调整项操作数附录及内部链接完整。
- 字形分片选择器保留原项及原页 SHA，拒绝截断金额；不改全局解析器或下载器。会计含义仍是可审查的显式选择。
- 五份 MIT 原创 PDF 涵盖两家虚构公司各两期、跨页表、口径/单位变化、缺值和图像扫描件。扫描的可见数字不会被假装识别。
- 四份实际公司正式披露已下载保留并通过 existing bounded parser 接入：Apple FY2024/FY2025 各 4 页、NVIDIA FY2024/FY2025 各 10 页。完整原件、正文提取和报告包留在独立数据目录，没有进入公开仓。

## 可运行入口与回执

```bash
node src/financial-report-cli.mjs help
node --test test/financial-report-cli.test.mjs
node scripts/financial-report-demo.mjs /absolute/new/demo-directory
```

测试：Node v26.11.1，14/14 pass、0 fail/skip。完整终端回执为 `v125-tests.txt`。使用新 CLI 进程跑冷启动，并阻断网络、子进程和 worker，实际验证离线 verify/recompute/trace。原件、计算输出及外层清单的篡改会失败；限制报告包总量以避免不可信清单触发无界内存读取。

真实披露：11 指标、6 比较、4 图；4 个正常跨期比较可计算，拆股计量基础和 GAAP/non-GAAP 差异的 2 个比较被阻止。四份原件中用于提取的物理页均已渲染人工核对。正式图 SVG 渲染核对通过。

正式数据集 SHA：`6ee393c9882254cfb5eb928b7156f736ef63644e4e340b261e8d4360aa6f9239`。

正式报告 manifest SHA：`224e84255626daa8ef41c8742c2a2327649f842693e6b41ba6d7545376020048`。

独立新进程复算后的 23 个成员（含 manifest）逐字节一致。`v125-verification.json` 留下原件 SHA、来源 URL、物理页/选择范围、数字事实、执行命令、实现文件摘要、比较结果和边界；没有复制发行人原文片段或 PDF。

完整接入步骤、协议、执行示例和解释边界在 `docs/financial-report.md`。

## 未验证项与明确边界

现有受控下载路径在当前环境分别遇到 `WEB_DNS_UNAVAILABLE` 和 `WEB_PLATFORM_DNS_INVALID`。实际正式披露通过已配置宿主传输保留原文件，再用显式 `retained-public-pdf@1` 回执接入；原生下载成功路径仍未验证。不会自动重试、不绕过现有受控下载策略，也不把 retained 路径写成原生下载成功。

没有 OCR、会计含义自动认证、私有 GUI 或生产集成。正式披露是公司 Q4/FY earnings statements，含未审计年度结果；不是审计年报认证。浮点算术模式明确声明，显示舍入不影响计算。离线字节一致性约束基于同一候选代码与锁定依赖，不保证任意后续渲染器的历史字节兼容。

## 合并时必须验证的一件事

在组合后的最终 `.20/.21` 共享接口上，仅执行一次“冷材料导入 → 指定物理页 → 锁定报告 → guarded offline verify/recompute”。确认 material identity、原页内容、original-read outcome 和 chart receipt 仍绑定同一组原字节。共享 `research-project` 的薄接线及 `.24` 相关修复由主 Agent 组合核对，本分支不追加覆盖。

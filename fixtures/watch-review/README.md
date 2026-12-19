# 复核一次 Daily Watch

使用仓库锁定依赖和 Node 26.15.1。以下样本在本机运行，不读取账户，不访问模型或消息服务，也不改早晚报时间。

```sh
node fixtures/watch-review/demo.mjs calendar
node fixtures/watch-review/demo.mjs review ./private-watch/fees
node fixtures/watch-review/demo.mjs alerts ./private-watch/alerts
node fixtures/watch-review/demo.mjs discipline ./private-watch/limits
node fixtures/watch-review/demo.mjs diagnose
```

- **时间窗**。例子包括上海午休和纽约延迟披露的净值。由日历提供方给出市场、时区、版本、当地日期、是否交易及对应的观测日。时间戳用带三位毫秒的 UTC 时间。检查区间含 opens，不含 expires。节假日和周末按市场日历列明，行政调休不自动视作交易日。日历缺口返回未知。过期窗口不补跑。
- **复核**。已确认跟进项的 id、revision 和 state 来自跟进记录。相对基准值的绝对差达到用户阈值才成为候选。优先级数字越大越先处理。示例包含无变化、越过阈值、转载、过期和缺失。查看每项的 rule、input、window、reason 与 review。转载保留原披露版本。首次只调用一次模拟复核，再运行同一目录可查看去重结果。
- **提醒**。提示、提示、严重、提示、解除、再次提示保留六条事实，模拟渠道接受三次。accepted 仅代表服务商接受。unknown 需要人工对账，不能自动重发。缺数据不解除风险。报表仍可从 facts 读取重复命中。
- **投资纪律**。已确认行业上限 20%，实际 21%，超出 1 个百分点。模型意见和待核反证独立展示。更正到 19% 后可从 versions 回查原值。比例精度为百万分之一基点，超出精度拒绝计算。模型无权修改规则或输入。
- **诊断**。五个应运行窗口中，四个有运行记录，两个覆盖完整。首次失败和成功重试在同一个 history。无变化、部分缺失、全部失败、漏跑和报告未送达分别列出。gaps 是缺少日历覆盖的日期，未计入应运行总数。

## 用已有记录排查

将获准读取的本地调度历史按 demo.mjs 导出的 diagnostic 结构投影为私有 JSON。Daily Watch 配置保留 id、after_ms、local_time、enabled、目标数 targets。按生效时间提供每次变更，包括暂停和恢复。每次尝试保留 watch_id、day、instant、status、email_state，附加事件时间 at、可用标的数 covered、当次新增复核数 reviews 和变化标记 changed。时间均为 Unix 毫秒。配置、心跳和尝试都要带宿主提供的 owner。只选已经授权的文件，命令行参数用于筛选，不代替宿主鉴权。

```sh
node src/schedule/watch-diagnose-cli.mts export.json OWNER WATCH_ID
```

命令只读，不执行任务或调用投递。按上海时区的原调度时间计算窗口，再按市场当地日期判断交易资格。lastSuccess 指最近一次报告生成完成，投递结果单独汇总。没有心跳、下一窗口或成功记录时为 null。

## 宿主接入

reviewWatches 的 authorize 每次核对当前跟进及规则版本。规则默认由宿主选择是否提供，未启用不调用。budget 为同一用户 UTC 日内允许的复核次数，调用前先预留一个名额。回执不确定时保留预留。调度时间和投递设置不随复核改变。

observeAlert 的 binding 从已确认渠道实时取得验证状态和版本，仅提供模拟回调。observeDiscipline 直接使用规则事实产生提醒，模型文本不参与严重度和解除判断。每次授权更正要保留新的输入或规则版本，通过 disciplineHistory 核对追加历史。以上接口只供受信任的本机宿主使用。账本放入专用私有目录，要求文件系统支持原子硬链接，不要接收客户端指定的目录或身份，也不要在有未核对的调用时清空历史。

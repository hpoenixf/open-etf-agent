[English](engineering-lab-roadmap.md) | **简体中文**

# Engineering Lab：基础设施与分布式系统路线图

**状态：Planned（2026-12-13）。** 总任务 [#184](https://github.com/hpoenixf/open-etf-agent/issues/184)。以定时投研、报告发布和通知投递等实际业务为载体，建立可重复的工程实验，比较不同架构实现。该路线与[主产品路线图](v1-to-v2.zh-CN.md)、[应用与生态集成](application-integration-roadmap.zh-CN.md)并行，不修改现有能力对标口径及发布门禁，不承诺生产接入、版本号或交付日期。

## 工作包与顺序

| 优先级 / 工作包 | 业务场景及工程能力 | 验收证据 | 依赖 |
| --- | --- | --- | --- |
| P0 · [LAB-01 / #185](https://github.com/hpoenixf/open-etf-agent/issues/185) | Docker/Compose、非 root 镜像、Git PR、CI 检查及不可变制品晋级 | 全新 checkout 启动，合成研究、重启后原报告回读、备份恢复与回滚回执 | 现有 CLI 与部署 |
| P0 · [LAB-02 / #186](https://github.com/hpoenixf/open-etf-agent/issues/186) | PostgreSQL 执行计划、索引、连接池、隔离级别、锁竞争与恢复 | 固定负载及可比 p50/p95/p99、锁、回滚及备份恢复；保留原账本语义 | 现有持久化；复用 #154 |
| P1 · [LAB-03 / #187](https://github.com/hpoenixf/open-etf-agent/issues/187) | Redis ETF 参考数据缓存、TTL、失效、热点及降级 | 命中率、延迟、上游请求、数据时点、缓存宕机；不缓存权威状态 | LAB-01 |
| P1 · [LAB-04 / #188](https://github.com/hpoenixf/open-etf-agent/issues/188) | Kafka 合成定时研究事件、分区、消费组、Offset、重试与死信队列 | 重放、Rebalance、崩溃、Broker 故障；队列积压与吞吐；不重复持久业务效果、不盲目重试模型 | LAB-01；适用时复用 #179 |
| P1 · [LAB-05 / #189](https://github.com/hpoenixf/open-etf-agent/issues/189) | Transactional Outbox、报告通知、可靠交接、对账及幂等 | 提交前后崩溃、确认丢失、重复消费及测试投递回读；区分外部 unknown | LAB-02；Kafka 可选；关联 #180 |
| P1 · [LAB-06 / #190](https://github.com/hpoenixf/open-etf-agent/issues/190) | 多实例 Worker/API、租约、Fencing、心跳、容量与恢复 | 并发抢占、网络/数据库/进程故障、取消、旧写入者拒绝；有界吞吐和恢复实测、原账本不变 | LAB-01/02 |
| P2 · [LAB-07 / #191](https://github.com/hpoenixf/open-etf-agent/issues/191) | 可选独立通知微服务、独立发布、HTTP/事件合同、服务 DNS、超时、背压与熔断 | 对比模块化单体与服务部署，验证兼容、故障隔离、研究发布不受影响 | LAB-05/06 |
| P2 · [LAB-08 / #192](https://github.com/hpoenixf/open-etf-agent/issues/192) | 本地 Kubernetes、探针、资源、持久卷、发布回滚；Prometheus/Grafana 或等价观测、事故响应 | 有界扩缩容、Pod/依赖故障、恢复、SLO、RTO/RPO、事故 Runbook | LAB-01/06；LAB-07 可选 |

P0/P1/P2 仅表示实验内部优先级。先做容器和数据库基础，再独立推进缓存、消息及分布式实验；每个工作包单独验收。优先本机容器或临时集群，不隐含云资源购买或生产迁移。

## 架构与安全边界

- 保留原 Session、Run、Admission、Publication、Schedule、Delivery 的事实责任；适配器不产生第二套权限、账本或状态 Owner。对比现有数据库协调与消息队列、进程内模块与独立服务，不预设分布式更优。
- 默认轻量 CLI、原部署与离线测试不依赖 Redis、Kafka 或 Kubernetes。实验依赖显式 opt-in、固定版本、有界资源；缓存键遵循身份和时效，缓存不是金融事实或访问授权的权威来源。
- 默认使用合成数据、假 provider、测试投递接收端及隔离数据库/命名空间。不使用个人持仓、原始 trace、真实密钥、真实收件人、无界付费请求或生产环境。付费/外部请求 unknown 先对账再决定重试，至少一次消息传输不等于外部投递恰好一次。
- Git 和 CI/CD 贯穿全部实验：独立审查 PR、锁定依赖构建、适用的原回归门禁、集成 smoke、制品身份与回滚证据；不为实验降低原有质量标准。
- 生产引入单独决策：先明确用户需求、对比简单实现、实测可靠性/延迟/成本并审查迁移回滚，再独立批准与验收；不为学习引入强制平台。

## 完成标准与学习成果

每个 Issue 交付 ADR（问题、机制、备选方案及不采用理由）、可运行命令与 fixture、固定版本及负载、基线/候选对比指标、故障注入与不变量验证、局限、清理/运维手册。保留失败结果。合成负载、离线测试、真实集成、公开 release 和线上验收分别记录。实验通过仅证明相应机制，不代表系统生产就绪或个人已熟练掌握；复核者应能独立复现实验、解释失效方式与架构取舍，而非只依赖 AI 生成代码。

现有基础：[PostgreSQL 部署](../hosted-project-postgres.md) · [定时投递](../schedule-delivery.md) · [部署恢复](../deployment-recovery.md) · [运维观测](../operator-observability.md)。

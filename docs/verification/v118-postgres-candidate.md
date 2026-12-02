# v1.0.18 candidate: PostgreSQL runtime persistence

[Configuration, cutover, and rollback](../hosted-project-postgres.md)

An explicitly PostgreSQL-bound research project can persist Session checkpoints, original Admission tickets, usage and Publication revisions without also writing SQLite. Project manifests, configuration and retained files stay with the project. Existing projects are not automatically migrated.

On the source branch, [the PostgreSQL qualification](https://github.com/hpoenixf/open-etf-agent/actions/runs/46660864471/job/142689700404) exercised a temporary PostgreSQL 17 database. A [separate cold snapshot run](https://github.com/hpoenixf/open-etf-agent/actions/runs/46660864554/job/142689703576) checked reads under three history sizes. These receipts apply only to their original source.

The release candidate adds a dedicated CI check for the integrated code using a new loopback database, an unprivileged application role and paired database/project restore. The normal Verify workflow covers documentation, packaging and Runtime regression. These checks are not a live model evaluation, production migration or hosted GUI qualification.

中文：显式绑定 PostgreSQL 的研究项目可持久化会话检查点、模型准入和发布正文；不会自动迁移旧项目。隔离数据库验收不代表托管环境已切换。

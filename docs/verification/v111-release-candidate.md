# v1.0.11 qualification and limits / 验证范围与限制

- Fixed implementation candidate: [a236e32](https://github.com/hpoenixf/open-etf-agent/tree/a236e32f9276ed1760b0660e6bca534e4664d22a). The guest service is off by default and is not a second Owner login. It has separate access, no tools or Owner data, a tab-local transcript, and bounded server scratch.
- The guest implementation at [7a217f4](https://github.com/hpoenixf/open-etf-agent/tree/7a217f45afe101a1edbdf370a32a74f1791de8c4) passed eight isolated, provider-free server tests. A separate owner-only preproduction smoke used one authorized inference request for a synthetic question; it returned a response. It is not a ten-task live qualification. Earlier browser checks used two independent browser contexts and a synthetic provider.
- No public guest endpoint, new account, extra usage, persistent guest transcript, or private evaluation GUI is activated. The earlier chart-export ordering and Daily Watch brief fixes are included. They are not guest features.
- See [deployment and rollback scope](../guest-mode.md). The optional Go profile does not turn an internal subscription into a service for third parties.

访客默认关闭，独立入口无 Owner 权限、数据和工具。服务器隔离测评八项通过，另用一条合成问题完成单次 Owner 私下预发实测。这不是十题付费测评，不代表公网访客入口、生产切换或投资质量认证。

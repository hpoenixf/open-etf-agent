# 用 Codex 或 Claude Code 上手 Fundlix

先看[产品指南](https://hpoenixf.com/fundlix/zh-CN/)，不用安装即可了解产品。要在本机跑通例子，请使用 [v1.4.0 正式版本](https://github.com/hpoenixf/fundlix/releases/tag/v1.4.0)及受支持的 Node.js：22 系列最低 22.23.2，24 系列最低 24.12.0，或 26 系列最低 26.8.1。自部署等其他模式使用 Node 26。

```bash
git clone https://github.com/hpoenixf/fundlix.git
cd fundlix
git checkout --detach v1.4.0
npm ci --ignore-scripts --no-audit --no-fund
npm run agent -- --case document-compare
```

安装需要下载依赖；随后示例不需要模型密钥，只使用附带的材料。在本机检查报告和证据即可，不开账户、不发真实模型请求、不付费。

## 复制给你的编码助手

> 帮我在本机试用 Fundlix。按本指南从官方 v1.4.0 和给定命令开始，核对 Node 版本，告诉我固定版本对应的提交。使用新目录或保留我的本地改动，不全局安装、不部署、不开放服务。先跑离线 document-compare，告诉我报告和证据保存在哪里；失败时说明原因。不要使用私人资料。
>
> 只有我另行要求配置真实模型时，才查看[仓库正式配置说明](https://github.com/hpoenixf/fundlix/blob/v1.4.0/docs/local-gui-live.md)。发出任何请求之前先核对服务商、官方端点、模型、权限和费用。只准备非密钥设置，告诉我应通过本机密钥管理器设置哪个环境变量；不要让我把密钥贴到对话里，也不读取、显示、记录、提交或上传它。不使用未经授权的 API、Yahoo 或备用服务商；我未确认具体请求和费用，不发真实请求、不订阅、不付费。先决条件不满足就说明，不要换路径绕过去。

引导式上手和更多接入仍在规划，不是这份教程已经交付的能力：[#314](https://github.com/hpoenixf/fundlix/issues/314)、[#417](https://github.com/hpoenixf/fundlix/issues/417)、[#418](https://github.com/hpoenixf/fundlix/issues/418)、[#419](https://github.com/hpoenixf/fundlix/issues/419)、[#420](https://github.com/hpoenixf/fundlix/issues/420)。

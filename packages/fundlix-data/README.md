# Fundlix Data · 独立包候选 / portable package candidate

面向研究的只读数据接口。把数值、指标、来源和日期一并保存：单位净值、累计净值、复权净值和场内收盘价不是一回事。无 Fundlix Runtime、界面、账户、PostgreSQL 或模型依赖。候选名 `@fundlix/data` 尚未发布；先从源码生成 tarball 验证，不从 npm 公网冒充已经可装。

```sh
# Node 26.15.1 is the checked reference environment. In this package directory:
npm ci --ignore-scripts
npm run build
node --test test/*.test.mjs
npm pack --ignore-scripts
# In an empty consumer directory:
npm install --offline --ignore-scripts /path/to/fundlix-data-0.1.0.tgz
./node_modules/.bin/fundlix-data
```

默认命令用明确标注的合成数据，零网络、不读取任何 Key。示例同日有 1.2345 的单位净值和 1.3200 的成交收盘价，不是实盘数值。可选 `--input FILE` 读取同结构本地文件。从 ESM 导入 `selectFundObservation`、`FundIdentity`、`FundObservation` 与 `FundQuery`；单位、币种、估值日、报告期、已知披露日和取数时刻可独立读取。缺值不补零，未披露或披露日期未知不用于历史当时已知计算。此包没有将现金或未覆盖持仓推算为收益。

### 免注册、免 Key：一天的官方参考汇率 / A first online read

`fundlix-data boc-usd-cad --on 2025-10-01` 从[加拿大央行 Valet](https://www.bankofcanada.ca/valet-api-how-to/)只读查询这一天的美元兑加元（每 1 美元折合多少加元）。不用注册、提供联系人或 Key。该值是研究用的每日参考率，不是基金净值、实时成交价，也不是 SEC 财务数据。无数据返回 `not-reported` 和 null，断网或限流不拿离线例子顶替。日期是原序列日期，`retrievedAt` 只是取数时间。默认无参命令保持离线，不会联系此服务。

One explicit GET; no credentials, no retry or fallback. Credit the Bank of Canada, note any transformations, and consult its [terms](https://www.bankofcanada.ca/terms/), including the prior notice of free availability when used through a paid product. The package contains no downloaded rate history. To give an agent a first task: run the default offline example; when online data is wanted, run the dated command above and return the requested date, source, status, units and value as reported. Do not replace an unavailable answer with the previous business day.

## 真实免 Key：SEC EDGAR

安装后的命令包含一个实用的官方财报读取器，不需数据账号或模型。按 [SEC fair-access 要求](https://www.sec.gov/search-filings/edgar-search-assistance/accessing-edgar-data) 设置你获准提供给 SEC 的姓名或组织及联系邮箱：

```sh
FUNDLIX_SEC_USER_AGENT='Your Name you@your-domain.example' \
  ./node_modules/.bin/fundlix-data sec-edgar --issuer AAPL --period-end 2025-09-27
```

首版只查 Apple 的一个财期和一个合并年报营收指标。返回官方 filing URL、财期、币种、单位及证据摘要。最多两个固定目标 GET，不联网回退，不扫描市场；缺合格联系人不请求。公开年报可用于手动核对，但安装验证不等于这台机器已成功访问 SEC API。

## 自备合法授权：同花顺 / Wind

- **同花顺**：先看[官方基金 REST 契约](https://github.com/Hithink-Tech-Org/Financial-API/blob/main/docs/api/fund/fund-performance.md#performance-nav)、[认证与额度](https://github.com/Hithink-Tech-Org/Financial-API/blob/main/docs/api/README.md)，本人在[官方管理台](https://fuyao.aicubes.cn/admin/)核权限。在宿主的安全凭据配置中设置 `HITHINK_FINANCE_API_KEY`，不是命令参数。由用户核对管理人原披露的公募场外基金完整 thscode、份额类别、记账币种和估值日后，才运行：
  `./node_modules/.bin/fundlix-data hithink-nav --live VERIFIED_THSCODE A YYYY-MM-DD CNY`。
  一次只做一个月序列的一个只读 GET，只取指定日单位净值；不追单据、不请求最新日期快照或交易、资金账户接口。单标的响应不一定回显代码，结果标 `request-only`；不会把接口响应时间当披露日期。缺 Key、无权、日/秒限额、缺日和上游错误不返回数值，不自动重试、不共享缓存、不自动付费。
- **Wind**：先从 [Wind Client API 官方入口](https://www.wind.com.cn/portal/zh/ClientApi/index.html) 核对你已有产品的许可。当前示例使用 [Wind 官方基金工具文档](https://github.com/Wind-Alice/AliceMarket/blob/ab8fa4cfc7904fa28d2a7297cd293d192eda3b5e/skills/wind-mcp-skill/references/fund.md)和[Fundlix 现有 Wind 指南](https://github.com/hpoenixf/fundlix/blob/main/docs/wind-fund-mcp.zh-CN.md)核许可，由本人在本机配置 `WIND_API_KEY`。当前 Wind 仍走 Fundlix 原 CLI（`npm run wind:fund -- --help`）；独立包未移入 Wind，不承诺免费。已有接口是场内未复权日收盘价，不拿来回答场外单位净值。
- **给编码助手的指令**：先跑安装后的无 Key demo；如用户选 SEC，只向 SEC 官方传用户确认的联系人；如用户选同花顺或 Wind，让用户在本地通过官方授权，绝不要求他把 Key 粘贴进聊天、日志、模型、截图或 Git。核对出处、观测日和指标口径；权限拿不到或限流就保留失败状态，不能代申请、自动订阅、猜基金代码或回填虚假值。仅保存用户有权使用的最少结果，不把软件许可证当数据授权。

**For users and coding agents:** Without a licensed account, use the offline sample or the no-key Bank of Canada command above. With an existing HiThink or Wind entitlement, use the vendor's official sign-in and let the account holder configure the local secret. Once an authorized user has verified the market/identifier, share class, currency and day, make one explicit read using the documented command. Do not sign up, spend money, paste keys into chat, infer a fund code, or treat a missing value as zero. The [Wind CLI example with an exact instrument and dates](https://github.com/hpoenixf/fundlix/blob/main/docs/wind-fund-mcp.zh-CN.md) is in the host repo, not the standalone npm tarball. A request-only symbol match or an exchange closing price does not validate a fund's published unit NAV.

## 基金重仓与历史股债持仓

从包入口导入 `readHiThinkHoldings`。本人确认授权、额度及完整代码后才传入 Key。以下为调用示例，不会由默认命令执行。

```js
import { readHiThinkHoldings } from '@fundlix/data';
const options = {
  thscode: process.env.VERIFIED_THSCODE,
  apiKey: process.env.HITHINK_FINANCE_API_KEY
};
const latest = await readHiThinkHoldings(options);
const historical = await readHiThinkHoldings({
  ...options,
  history: { asset: 'stock', reportType: 'quarter', end: '2026-06-30' },
  knownBy: '2026-07-31'
});
```

[最新重仓](https://github.com/Hithink-Tech-Org/Financial-API/blob/main/docs/api/fund/portfolio-holdings.md)只请求一次，保留股票、债券和基金三种资产。[历史查询](https://github.com/Hithink-Tech-Org/Financial-API/blob/main/docs/api/fund/fund-portfolio.md)先查对应的股票或债券（`bond`）报告期列表，匹配后才发第二个请求。两种查询均不保证完整持仓，未覆盖部分不能按零计算。权重保留百分数原值，最新重仓分母为基金资产净值，历史接口未明确分母，保留 null。指定上海日期 `knownBy` 后，披露日未知、晚于截止日或有更晚修改时整份结果不提供持仓。省略该参数仅描述目前能读到的报告。

**管理人原表抽查**。易方达标普500指数证券投资基金（LOF）两期报告 §5.4.1 均列出 Apple Inc（AAPL US）。用公允价值除以 §3.1 的 A、C 类期末基金资产净值之和，金额单位为人民币元。

| 报告期末 | 报告送出日 | 公允价值 | 合计净资产 | 复算及原表 |
| --- | --- | ---: | ---: | ---: |
| [2026-06-30](https://cdn.efunds.com.cn/owch/data/bulletin/20260721/%E6%98%93%E6%96%B9%E8%BE%BE%E6%A0%87%E6%99%AE500%E6%8C%87%E6%95%B0%E8%AF%81%E5%88%B8%E6%8A%95%E8%B5%84%E5%9F%BA%E9%87%91%EF%BC%88LOF%EF%BC%892026%E5%B9%B4%E7%AC%AC2%E5%AD%A3%E5%BA%A6%E6%8A%A5%E5%91%8A.pdf) | 2026-07-21 | 99,584,626.27 | 1,666,915,417.68 | 5.97% |
| [2026-09-30](https://cdn.efunds.com.cn/owch/data/bulletin/20261027/%E6%98%93%E6%96%B9%E8%BE%BE%E6%A0%87%E6%99%AE500%E6%8C%87%E6%95%B0%E8%AF%81%E5%88%B8%E6%8A%95%E8%B5%84%E5%9F%BA%E9%87%91%EF%BC%88LOF%EF%BC%892026%E5%B9%B4%E7%AC%AC3%E5%AD%A3%E5%BA%A6%E6%8A%A5%E5%91%8A.pdf) | 2026-10-27 | 109,349,225.12 | 1,641,400,472.86 | 6.66% |

以上为管理人报告复算。同花顺接口只做了注入响应测试，未验证真实权限、字段覆盖或数值一致性。

## 2.0 候选成熟度

本目录可单独迁移：`src/` + `examples/` + `test/` + `package.json` + `package-lock.json` + `tsconfig.json` + 本文与许可证。现阶段包含 SEC、加拿大央行汇率、同花顺净值与持仓接口、供应商无关数据契约与合成回归，未发包。正式拆仓仍需 npm 名称/所有权与发布授权、独立 CI、发布产物来源及版本兼容、至少一笔已授权同花顺值对照管理人同日同份额披露，记录价格/净值、币种和精度。Wind 原生适配、多源比对、持仓穿透、默认付费、全市场覆盖和数据再分发不是本切片。

## 基金身份与公开披露抽查（2026-12-19）

从易方达各份额详情页读取名称、份额、计价单位和净值日期，从页面所列 2026 年三季报核对持仓。表中“可查”只表示管理人公开披露。所有有效样本的同花顺净值、持仓权限及代码后缀均**未实测**，不得用此表拼接请求或推断全市场覆盖。

| 管理人入口 | 市场与份额 | 币种 | 单位净值日 | 持仓可查范围 |
| --- | --- | --- | --- | --- |
| [易方达沪深300ETF 510310](https://www.efunds.com.cn/fund/510310.shtml) | 上交所，场内 .SH | CNY | 2026-12-18 | 季报 §5.3.1 前十大股票 |
| [易方达沪深300ETF联接A 110020](https://www.efunds.com.cn/fund/110020.shtml) | 场外 A | CNY | 2026-12-18 | 联接基金季报 §2.1.1 目标 ETF 为 510310，§5.4.1 直接持股 |
| [易方达沪深300ETF联接C 007339](https://www.efunds.com.cn/fund/007339.shtml) | 场外 C | CNY | 2026-12-18 | 同一联接基金组合，份额净值单列 |
| [易方达标普500指数（QDII-LOF）161125](https://www.efunds.com.cn/fund/161125.shtml) | A 类人民币，深交所上市 .SZ | CNY | 2026-12-17 | 季报 §5.4.1 前十大股票及存托凭证 |
| 12X（合成无效代码） | 本地拒绝 | — | 不请求 | 不请求 |

.SH 和 .SZ 标注上市市场。场外渠道的 .OF 见[供应商示例](https://github.com/Hithink-Tech-Org/Financial-API/blob/main/docs/api/fund/portfolio-holdings.md)，管理人页面无法证明某个 thscode 已获供应商确认。若只有“沪深300联接”或未指定 QDII 币种，先确认完整代码、渠道、份额和币种。查询联接份额时保留它自己的代码，穿透时再查目标 ETF。遇到境外休市或披露滞后，按估值日精确匹配，缺日留空。

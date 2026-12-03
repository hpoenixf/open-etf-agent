# 多份财报：锁定原页、明确口径、离线复算

这是 `v1.0.25` 的独立 CLI 候选。入口是 `node src/financial-report-cli.mjs`；不依赖私有 GUI、模型凭据或生产服务。它把公告选择、原始 PDF、页级读取、指标选择、单位与会计口径、跨期计算、按正文顺序出现的图、逐值证据串成一个可搬走的本地报告包。

报告包保留原始 PDF，所以应存放在仓库之外。公开仓只包含协议、CLI、生成脚本、来源 URL/哈希和 MIT 原创合成素材。真实公司的正式披露 PDF 没有随仓库分发。

## 先跑完整用户路径

使用仓库要求的 Node 26 和锁定依赖。下面的演示不访问网络，读取仓库里的五份原创 PDF：两家虚构公司各两期，加一份图像扫描件。

```bash
DATA_DIR=$(mktemp -d)
node scripts/financial-report-demo.mjs "$DATA_DIR/demo"

node src/financial-report-cli.mjs catalog --catalog "$DATA_DIR/demo/catalog.json" --company 'Lyra Synthetic'
node src/financial-report-cli.mjs search --workspace "$DATA_DIR/demo/workspace" --query 'Lyra income'
node src/financial-report-cli.mjs find --workspace "$DATA_DIR/demo/workspace" --id lyra-fy2024 --query 'Net income'
node src/financial-report-cli.mjs page --workspace "$DATA_DIR/demo/workspace" --id lyra-fy2024 --number 2

node --import ./scripts/financial-report-offline-guard.mjs src/financial-report-cli.mjs verify --bundle "$DATA_DIR/demo/report"
node --import ./scripts/financial-report-offline-guard.mjs src/financial-report-cli.mjs recompute --bundle "$DATA_DIR/demo/report" --out "$DATA_DIR/recomputed"
node --import ./scripts/financial-report-offline-guard.mjs src/financial-report-cli.mjs trace --bundle "$DATA_DIR/demo/report" --id orion-adjusted-growth
```

打开 `$DATA_DIR/demo/report/report.html`。正文每个关键金额都能回到包内 PDF 的物理页；计算链接能跳到两个操作数。没有出现在正文表格中的调整项原料会自动进入 Supporting operands 附录，避免出现悬空链接。Markdown 版本、图形 SVG、机器可读数据和证据也在同一目录。

离线 guard 会阻止网络、DNS、子进程和 worker 调用。它是验收插桩，不能代替操作系统网络隔离。演示的 verify、recompute 和 trace 在该 guard 下以新进程实际运行。旧 PDF 不会重抓，旧文本不会重新解析；重新生成的完整文件清单和字节与原包一致。

## 选择公告与读取物理页

`financial-disclosure-catalog@1` 是显式输入的公告清单，每项包括 `id`、公司、标题、公告 URL、PDF URL、报告期间、声明的会计口径、合并范围和分发属性。`catalog --company` 返回可选择的公告；`import`、`acquire`、`import-retained` 必须使用清单中的确切 ID。清单或搜索结果只代表发现，不能被算作已读取原文。

```bash
node src/financial-report-cli.mjs init --workspace "$DATA_DIR/official"
node src/financial-report-cli.mjs catalog --catalog fixtures/financial-report/official-catalog.json --company Apple
node src/financial-report-cli.mjs acquire --workspace "$DATA_DIR/official" --catalog fixtures/financial-report/official-catalog.json --id apple-fy2024
node src/financial-report-cli.mjs find --workspace "$DATA_DIR/official" --id apple-fy2024 --query 'Net income'
node src/financial-report-cli.mjs page --workspace "$DATA_DIR/official" --id apple-fy2024 --number 1
```

读取返回物理页号、原始 PDF 的 SHA-256、页文本的 SHA-256、逐项行号、表格和 `original-read-outcome@1`。这里的行号是既有 PDF 解析器的文本项序号，不声称等同于视觉排版的一行。搜索结果返回的是发现线索和对应的 `page` 命令；数值选择必须以锁定页为依据。

三条接入路径有明确边界：

| 命令 | 复用能力 | 适用内容与边界 |
| --- | --- | --- |
| `import --pdf FILE` | `.20` 的 `research-materials`、`loadProjectSources`、`readCurrentKnowledgePage` | 既有本地材料限制；不放宽全局 PDF 大小或页数限制 |
| `acquire` | 既有 `acquireApprovedWebPdf` 和 `prepareLinkedWebPdfSnapshot` | 显式选中的公开 PDF URL，受控网络配置，8 MiB/64 页既有 linked-PDF 上限；没有自动重试 |
| `import-retained --pdf FILE --receipt FILE` | 同一个 bounded linked-PDF parser 和 `.21` 原文读取结果 | 上游或操作者已保存的正式披露原件，必须显式附传输回执；不会把这条路径标成 CLI 原生下载成功 |

`search` 直接调用 `.20` 当前材料检索，覆盖通过材料生命周期接入的内容。`find --id` 对一份已选的不可变原件使用既有 BM25 索引，映射回真实物理页；它也适用于 retained/linked 原件。如果原 PDF 把每个字形拆成独立文本项，发现时可使用逐字形拼接投影，原页字节和读取结果不会被修改。

同一 ID 再导入相同原字节是幂等操作；同一 ID 指向不同字节或不同元数据会被拒绝。更新公告应使用新的明确 ID，旧报告仍绑定原记录。

### 显式接收已经保存的原件

传输回执协议如下。SHA 和字节数必须由原文件计算；URL 必须与清单完全一致。`transport` 应如实说明取得原件的方式。回执是操作者的来源记录，既不是发行人签名，也不凭其存在证明发行人身份。

```json
{
  "schemaVersion": "retained-public-pdf@1",
  "requestedUrl": "https://issuer.example/statement.pdf",
  "finalUrl": "https://issuer.example/statement.pdf",
  "retrievedAt": "2026-12-02T13:59:30Z",
  "originalSha256": "<64 lowercase hex characters calculated from the original>",
  "originalBytes": 123456,
  "transport": "Operator retained original using the approved host transport"
}
```

```bash
node src/financial-report-cli.mjs import-retained --workspace "$DATA_DIR/official" --catalog fixtures/financial-report/official-catalog.json --id apple-fy2024 --pdf "$DATA_DIR/originals/apple-fy2024.pdf" --receipt "$DATA_DIR/originals/apple-fy2024.receipt.json"
```

本候选的实际环境中，原生 `system-direct@1` 返回 `WEB_DNS_UNAVAILABLE`，`platform-doh-pinned@1` 返回 `WEB_PLATFORM_DNS_INVALID`。正式四份披露的验收是通过已配置宿主传输保留原文件和回执，再显式执行 `import-retained` 完成；没有把下载环境问题写成原生路径已验证，也没有新造一套 PDF 下载器。

## 从页证据生成指标

`financial-report-plan@1` 是提取与解释的完整计划。工作区里的 `plan.json` 演示文件可以直接打开、修改、复核，再执行 `lock --plan`。它包括选中的 disclosure IDs、指标、会计调整、跨期比较和正文 sections。可选的 `sourcePins` 必须为每份选择的原件指定 SHA；正式披露演练脚本强制使用四个已核对的原始 SHA，以阻止发行人替换文件后继续沿用旧选择器。

指标与比较共用全局唯一 ID，避免追溯时选错对象。指标不能直接输入一个 `value`。数值来自四种显式选择：

| selector | 行为 |
| --- | --- |
| `line-token` | 指定页、解析项行号与完整数值 token；拒绝日期、残缺千分位等非完整数字 |
| `table-cell` | 指定既有原生表格的页、表、行、列；保留单元格坐标、表头、行标签和单位提示 |
| `glyph-span` | 用页内起止行选择完整的一段单字符数字项；保留所有原项、拼接规则和原页 SHA；截去金额末位会被拒绝 |
| `missing` | 指定查阅页及 `not-disclosed`、`not-reported-for-period`、`no-text-layer`、`ambiguous` 或 `unreadable`；值为 null |

每个提取项还必须明确提供 `unit`、`normalizedUnit`、`basis`、`scope`、`measurementBasis`、`period` 和原页上下文区间。正文中的数字、原文数字、单位、变换系数、上下文及阅读结果都被放进同一个 metric receipt。跨页表格可同时引用前页的单位/期别表头与后页的数值行。

操作者选定的是某一行/单元格代表哪个财务概念及期间。这些含义需要复核，代码不会根据“找到了一个数字”就认证其会计含义。扫描件没有文本层时，当前候选没有 OCR，扫描中肉眼可见的金额也不能成为文本提取值。没有未审核 OCR 文本注入入口。

### 单位与会计口径

支持显式金额尺度转换，包括 USD、CNY、HKD 的已列举单位，以及百分比、倍数、份额和每股金额。变换只允许同币种、同量纲，记录 `reportedValue * factor`。没有隐式汇率换算。

会计调整是单独的带证据指标：明确原指标、调整项、`add`/`subtract`/`divide`、目标口径、目标计量基础及解释。每个调整项也必须来自锁定原文；不存在用常量补齐缺口的接口。跨公司、不同期间、范围或不匹配单位不能被直接相加。调整依赖关系可递归追溯到每个原始操作数。

跨期比较要求公司、概念、标准化单位、会计口径、合并范围、计量基础和期间类型一致，时间顺序正确，期间长度差不超过 7 天。差值和增长率来自既有 deterministic change calculator；缺值或口径不匹配时两者均为 null 并保留原因。零基数/负基数可以展示金额差，但增长率留空并说明边界。

运算使用声明过的 IEEE-754 binary64；显示最多六位小数，显示四舍五入不反向进入运算。精确机器值与操作数留在 `dataset.json`。这提供可复算性，不声称十进制定点账务精度。

## 锁定、报告与离线验证

```bash
node src/financial-report-cli.mjs lock --workspace "$DATA_DIR/demo/workspace" --plan "$DATA_DIR/demo/plan.json"
# 用上一命令返回的 lockSha256：
node src/financial-report-cli.mjs report --workspace "$DATA_DIR/demo/workspace" --lock '<lockSha256>' --out "$DATA_DIR/new-report"
node src/financial-report-cli.mjs verify --bundle "$DATA_DIR/new-report" --expected-manifest '<manifestSha256 returned by report>'
node src/financial-report-cli.mjs trace --bundle "$DATA_DIR/new-report" --id orion-revenue-growth
```

输出目录必须不存在；旧报告不会被覆盖。`lock.json` 固定计划、原件、提取结果及数据集哈希。报告包包含：

| 文件 | 用途 |
| --- | --- |
| `report.html` / `report.md` | 正文、原页链接、计算操作数、口径说明、缺值说明、按 sections 顺序排列的图 |
| `dataset.json` | 唯一指标、标准化、调整和比较数据源 |
| `charts.json` / `charts/*.svg` | 通过既有 financial-chart evidence/compiler 生成的图规范和实际 SVG；值来自 dataset |
| `trace.json` | 每个指标与比较的 receipt、操作数、原页、选择项和上下文 |
| `lock.json` | 固定的提取计划、原件/证据记录和 dataset SHA |
| `evidence/` | 本地原始 PDF、按物理页保留的解析结果、来源记录 |
| `manifest.json` | 所有成员的大小和 SHA、锁定根及自身校验 |

图保留缺值；所有值缺失或系列口径不兼容会显式显示不可画。报告、图数据和计算只读一个 dataset，不各自重新取数。外部链接不会被验证/重算命令访问。

清单本身也固定为 canonical UTF-8 JSON 原字节，重新排版空白会触发校验失败。验证不仅检查文件校验和，还重新执行选择、单位转换、调整、比较和渲染，并按字节对照所有制品。即使有人只改指标结果后重写外层文件清单，重新计算仍会发现不一致。外部保存的 `manifestSha256` 是完整根的锚点；没有外部锚点时，哈希不能防止攻击者整体重写整个证据包。

离线验证应使用生成包时同一候选代码和锁定依赖。格式 `@1` 不是跨任意未来渲染器版本的字节兼容保证。升级后的历史重验应保留原候选制品或显式迁移，不能默默更新原报告。

## 两家公司、各两期的正式披露演练

`fixtures/financial-report/official-catalog.json` 选择 Apple 与 NVIDIA 的 FY2024/FY2025 Q4/FY 公司正式结果披露。它们包含未审计年度财务结果；不是将 earnings release 冒充审计年报。四份原始 PDF 的固定 SHA、物理页、提取选择、复算结果及执行回执在 `engineering/v125-verification.json`。

四份文件经上述 admission 接口进入工作区后，运行：

```bash
node scripts/financial-report-official.mjs "$DATA_DIR/official" "$DATA_DIR/official-report"
node --import ./scripts/financial-report-offline-guard.mjs src/financial-report-cli.mjs verify --bundle "$DATA_DIR/official-report"
node --import ./scripts/financial-report-offline-guard.mjs src/financial-report-cli.mjs recompute --bundle "$DATA_DIR/official-report" --out "$DATA_DIR/official-recomputed"
```

该脚本只建立固定源的提取/报告计划，复用同一金融报告实现。它不下载 PDF，也不硬编码财务数值。原件变动时会失败，必须另行复核，不能在未知新文件上继续应用旧选择器。

正式演练生成 11 个原文指标、6 项比较、4 张图。Apple 年度收入和净利润取物理第 1 页；NVIDIA 年度数据取第 2 页，并保留需要的跨页表头。NVIDIA 两份原始披露的每股金额使用不同拆股基础，直接比较被阻止；GAAP 与 non-GAAP 净利润也不会被混算。

四种困难样本由可公开分发的合成 PDF 补齐：跨页表格保留两页证据；USD billion/million 明确换算；GAAP/non-GAAP 先拒绝直接比较，再演练带原页说明的调整；缺值和图像扫描保持 null。合成公司和原件均明确标识，不作为真实金融事实。

## 验收与集成边界

```bash
node --test test/financial-report-cli.test.mjs
```

测试以实际 CLI 子进程跑冷启动，覆盖目录选择、导入、搜索、读页、锁定、报告、原页追溯、同数据图表、离线重算、缺值/扫描、单位/口径、原件改动、伪造结果、重复导入和不覆盖旧报告。离线 guard 下的验证与重算不启动 PDF 解析器。正式披露冷验收和合成 fixture 验收分开记账，真实材料不成为单元测试下载依赖。

本候选只新增金融报告模块，依赖 `.20` 材料生命周期和 `.21` 原文结果协议。没有改 `research-cli`、全局 PDF/parser/transport、计算 owner 或 chart owner。随独立候选包含的 `.20/.21` 文件是锁定依赖来源，合并时不要重复套用。

**合并时必须验证的一件事：** 在最终组合后的 `.20/.21` 共享接口上，执行一次“冷导入 → 指定物理页 → 锁定报告 → guarded offline verify/recompute”，确认材料页 identity、original-read outcome、chart receipt 仍绑定同一份原字节。由主 Agent 对组合接口统一执行，避免五条线重复跑同一底座。

未验证项：此环境原生受控下载成功路径；真实扫描件 OCR（功能未提供）；模型自主会计解读或人工审计认证；生产/private GUI 接入。没有上线、部署、发版或真实账户材料。

### 2026-12-03：与稳定 1.0.18 的接线及下载边界复验

候选已纳入固定稳定 main `4f4b479279faed343520117fd4adef85d4c8119d` 的依赖变化。`research-cli` 同时保留 `.16` 的 action draft 解析与 `.20/.21` 的知识查询及原文读取入口；本财报模块及 transport/parser owner 的字节没有改变。

新增针对 `acquire` 的两个验收流程，命令为 `node --test --test-reporter=tap --test-concurrency=1 test/financial-report-acquire.test.mjs`。测试通过既有网络插桩，运行真实 CLI、受控 transport 与 PDF parser，覆盖 direct/platform 两种路径、同一数据集的报告与图、重复读取零请求，以及 robots、未授权跳转和截断响应的拒绝。14 个报告包成员在禁网新进程中复算后字节一致。这是受控合成网络验收。

实际 Apple 固定 URL 的两个原生 profile 各尝试一次，仍分别返回 `WEB_DNS_UNAVAILABLE` 与 `WEB_PLATFORM_DNS_INVALID`，没有形成披露记录。原生公开下载成功仍未验证，没有放宽网络规则。原始失败和最终增量回执见 `engineering/v125-20261203-acquisition.json`；旧 14 例及正式披露结果保留，不重新累计。

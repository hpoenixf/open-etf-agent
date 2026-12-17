export const copy = {
  en: {
    language: 'en',
    labels: ['Home', 'Product', 'Try it', 'Roadmap', 'Reading'],
    skip: 'Skip to content',
    nav: 'Product navigation',
    docs: 'Fundlix · Open-source product',
    switch: '简体中文',
    about: 'Open-source research workspace',
    github: 'GitHub',
    footer: 'Product site · not investment advice',
    techSite: 'Engineering articles',
    cta: ['Try without a key', 'See what Fundlix does'],
    stage: ['Available', 'Pilot / optional mode', 'Planned'],
    headings: [
      [
        'Research you can check again.',
        'Fundlix is a self-hosted workspace for investment and wealth research. Trace a claim to its source and reopen the saved result without doing the work again.',
        'Investment research workspace'
      ],
      [
        'From source to a report you can verify.',
        'See which Fundlix capabilities you can use now, and what needs separate configuration.',
        'Fundlix product'
      ],
      [
        'Run your first Fundlix example.',
        'Start the local workbench or run the offline CLI. Both trial paths use synthetic materials and require no model key.',
        'Fundlix trial and docs'
      ],
      [
        'Build toward decisions you can revisit.',
        'Our direction: help people explain how their money, time and life choices fit together. Here is what exists, what is in pilot and what is planned.',
        'Fundlix vision and roadmap'
      ],
      [
        'Read how the machinery works.',
        'Selected engineering notes that explain the product behind the report. Full technical lessons stay on the separate engineering site.',
        'Fundlix reading list'
      ]
    ],
    mascot: 'Xiaoling, the Fundlix mascot',
    demoLine: 'Synthetic materials · no model key needed for either trial',
    homeTitle: 'Three ways to get to know Fundlix',
    homeChoices: [
      [
        'Start with the product',
        'See evidence, report readback and the boundary between local trials and optional integrations.',
        'View product'
      ],
      [
        'Try without your own data',
        'Start with a bundled synthetic example. Follow a citation and see what a saved result looks like.',
        'Open the trial guide'
      ],
      [
        'See where it is going',
        'Understand the long-term wealth and life questions we want to support, without confusing them with shipped features.',
        'Explore the roadmap'
      ]
    ],
    proofTitle: 'What you should be able to check',
    proof: [
      'Open a report from a completed run.',
      'Follow a citation to the source that supports the claim.',
      'Open the same report again without sending another request.'
    ],
    proofHint:
      'Completing a run, keeping evidence intact and drawing a sound investment conclusion are separate checks.',
    currentTitle: 'What you can do now',
    features: [
      [
        'Open the self-hosted workspace',
        'Explore a synthetic research task, inspect the selected source and reopen the saved report in your browser. The local workspace stores state in PostgreSQL.'
      ],
      [
        'Recompute a financial report',
        'Use the synthetic financial-report exercise to inspect the original PDF pages, trace calculation operands and verify the bundle offline.'
      ],
      [
        'Compare two ETF snapshots',
        'Run the published comparison example with prepared snapshots. Check overlapping holdings and distinguish unavailable data from zero. It is not a live market feed.'
      ],
      [
        'Try the terminal workflow',
        'Run a local document comparison and inspect the output, evidence manifest and run trace. The sample does not need a database or model key.'
      ]
    ],
    optionalTitle: 'Live research is a different setup',
    optional:
      'Use a separate local project, your own authorized provider and a deliberate budget. The offline trial does not access your broker, place trades, send mail or read someone else’s holdings. A GitHub release is not a hosted rollout.',
    trialTitle: 'Choose a trial path',
    browser: [
      'Local workspace in a browser',
      'Use Docker Engine 28+ and Compose v2 with --wait support. This command builds locally from the source checkout and starts its own PostgreSQL; there is no hosted trial here.',
      'Open 127.0.0.1:19876 on the same computer. Select a fee or tracking synthetic source, then ask a question. Use docker compose down to stop without deleting trial data.',
      'Full workspace setup'
    ],
    terminal: [
      'Offline document comparison',
      'Use npm and the Node.js versions listed in the current repository quickstart. Installation and the initial build need dependencies; the bundled exercise itself runs offline.',
      'The terminal prints a run directory. To reproduce a fixed release, check out its tag before installing.',
      'Current Node.js requirements'
    ],
    verifyTitle: 'Verify a result',
    verify: [
      'In the workspace, open the source panel next to a cited result. On the CLI, find a supported conclusion in report.md.',
      'Inspect manifest.json and run.jsonl in the CLI output. For the financial-report exercise, open report.html and follow a citation to an original PDF page inside the bundle.',
      'Reopen the saved result rather than submitting the same research again.'
    ],
    bundle: 'Reproduce the financial-report exercise',
    recover: 'Verify a portable bundle',
    operateTitle: 'Deploy, upgrade or troubleshoot',
    operating: [
      'Already have PostgreSQL? Use an independent database and low-privilege login. Follow the local workspace guide; open the address printed by the process.',
      'For a real-model workspace, start with the dedicated live guide. Do not add --live to the synthetic command.',
      'If a step fails, report the version, command, and sanitized error. Do not include keys, account information, holdings or source files.'
    ],
    limitsTitle: 'What the trial does not do',
    limits:
      'The bundled example uses synthetic data. It does not place trades, access a hosted account or send mail. The result is for research and education, not investment advice.',
    roadmapTitle: 'Delivery stages, not date promises',
    roadmap: [
      [
        'Make the current workspace easier to use',
        'The offline CLI and local PostgreSQL workspace are already available. The next polish pass should lower installation friction and improve the first-run experience.'
      ],
      [
        'Try real research deliberately',
        'Optional real-model use is configured by the operator. We want to make the difference between demo data, real material and confirmed results clearer before expanding it.'
      ],
      [
        'A long-term wealth and life plan',
        'Planned: compare retirement, savings and career paths from assumptions you choose. Keep a reproducible baseline and show why each scenario changes the result.'
      ],
      [
        'Bring your preferences with you',
        'Planned: preview and confirm relevant preferences from another assistant, without importing balances and trades as if they were verified records.'
      ]
    ],
    scenario: [
      'What if I pause saving for a year?',
      'A planning example for a future phase: compare the two cash-flow paths, show months where the gap changes, and keep the original plan untouched. This planning work is not part of the current trial.'
    ],
    labLinks: ['Workspace roadmap', 'Wealth and life proposal', 'Memory import proposal'],
    readingTitle: 'Four chapters to start with',
    read: [
      [
        'From first question to reopening the report',
        'Follow a small research task from its input to the saved result. Start here if you want to know what you can open, cite and re-check.'
      ],
      [
        'How an Agent can evolve without moving everything at once',
        'See how the model, orchestration and tools stay replaceable. Includes the two-worker PostgreSQL handoff experiment with simulated sends.'
      ],
      [
        'When can two Agent runs be compared?',
        'Use comparable run pairs instead of treating an incomplete or differently configured run as a clean baseline.'
      ],
      [
        'The six-layer view: prompt to answer',
        'Map the system boundary from user intent and permissions to tools, publication and interface.'
      ]
    ],
    readingLink: 'Read chapter ↗'
  },
  zh: {
    language: 'zh-CN',
    labels: ['首页', '产品能力', '试用与文档', '愿景与路线', '精选阅读'],
    skip: '跳到正文',
    nav: '产品导航',
    docs: 'Fundlix · 开源产品',
    switch: 'English',
    about: '开源投资研究工作台',
    github: 'GitHub',
    footer: '产品站 · 不提供投资建议',
    techSite: '技术文章站',
    cta: ['不用密钥，先试一次', 'Fundlix 能做什么'],
    stage: ['现在可用', '试点 / 可选配置', '规划中'],
    headings: [
      [
        '做一次研究，之后还能核对。',
        'Fundlix 是可自部署的投资与财富研究工作台。沿报告引用找到原文，再打开同一份结果，不必重新做一遍。',
        '投资研究工作台'
      ],
      [
        '从一份资料到一份可核对的报告。',
        '看看 Fundlix 现在能做什么，以及哪些能力需要单独配置。',
        'Fundlix 产品能力'
      ],
      [
        '先跑一份报告，再核一条引用。',
        '浏览器工作台和离线命令行都可以试。两条试用路径使用合成资料，不需要模型密钥。',
        'Fundlix 试用与文档'
      ],
      [
        '把重要决定留成可以回看的方案。',
        '我们想帮助用户说清钱、时间和人生选择怎样彼此影响。这里区分当前可用、试点和后续规划。',
        'Fundlix 愿景与路线'
      ],
      [
        '想知道底层怎么做？从这四篇开始。',
        '精选与产品最相关的工程文章，解释报告背后的实现。完整教程仍放在独立技术站。',
        'Fundlix 精选阅读'
      ]
    ],
    mascot: 'Fundlix 吉祥物小翎',
    demoLine: '使用合成资料试用 · 不需要模型密钥',
    homeTitle: '按你想做的事进入',
    homeChoices: [
      [
        '先了解产品',
        '看当前支持的核对证据、报告回读，以及本机试用与可选集成的区别。',
        '看产品能力'
      ],
      ['不带个人数据试一次', '用项目自带的合成例子，走一遍报告、引用和原文。', '打开试用文档'],
      [
        '看看后面往哪里走',
        '了解财富计划和人生选择为什么放在一起，以及哪些只是后续设想。',
        '看愿景与路线'
      ]
    ],
    proofTitle: '拿到报告，至少能做这三件事',
    proof: [
      '打开一次已完成的研究报告。',
      '沿一条引用点回支持这句结论的原文。',
      '再打开同一份报告，不发起第二次请求。'
    ],
    proofHint: '一次运行完成、证据完整、投资结论正确，需要分别核对。',
    currentTitle: '现在可以做什么',
    features: [
      [
        '打开自托管投研工作台',
        '用一份合成资料完成试用，在浏览器核对所选原文，重新打开原报告。本地工作台用 PostgreSQL 保存状态。'
      ],
      ['复算一份财报报告', '用合成财报样例核对 PDF 原页、计算操作数和可离线校验的报告包。'],
      [
        '比较两份 ETF 快照',
        '用准备好的固定快照尝试对比，核对持仓重叠，区分没有数据与数值为零。不是实时行情。'
      ],
      [
        '试试命令行工作流',
        '在本机对比两份文档，再看报告、证据清单和执行记录。合成示例不需要数据库和模型密钥。'
      ]
    ],
    optionalTitle: '接入真实模型，需要单独配置',
    optional:
      '用一个独立的本地项目、你有权使用的服务商和明确预算。离线试用不会连接券商、替你下单、发送邮件或读取别人的持仓。GitHub 发版与线上部署是两回事。',
    trialTitle: '选一种试用方式',
    browser: [
      '在浏览器里打开工作台',
      '使用 Docker Engine 28 以上和支持 --wait 的 Compose v2。命令在源码目录本机构建、启动独立 PostgreSQL；这里并没有提供托管试用。',
      '在同一台电脑打开 127.0.0.1:19876，选择费用或跟踪表现的合成资料提问。用 docker compose down 停止试用并保留数据。',
      '工作台完整步骤'
    ],
    terminal: [
      '在命令行离线对比文档',
      '准备 npm 和仓库快速上手里当前支持的 Node.js 版本。首次安装和构建需要依赖；内置例子本身可以离线运行。',
      '终端会打印运行目录。要复现固定发布，先检出对应的版本标签，再装依赖。',
      '当前 Node.js 支持版本'
    ],
    verifyTitle: '核对这次结果',
    verify: [
      '在工作台打开引用旁的来源面板；命令行则从运行目录打开 report.md，挑一句有引用的结论。',
      '用 manifest.json 和 run.jsonl 看证据和执行过程。财报样例可从 report.html 的引用打开随包 PDF 的原始页。',
      '再打开同一份已保存报告。只想重新阅读时，不必重新运行。'
    ],
    bundle: '复现财报样例',
    recover: '验证可携带的报告包',
    operateTitle: '部署、升级和排查',
    operating: [
      '机器上已有 PostgreSQL 时，用独立数据库与低权限账号。按本机工作台指南启动，在终端输出的地址打开。',
      '要接真实模型，请按专门的配置指南走；不要给合成演示命令直接加 --live。',
      '失败后可附版本、命令和脱敏错误报告问题，不要粘贴密钥、账户资料、实际持仓或原始材料。'
    ],
    limitsTitle: '试用不包括什么',
    limits:
      '自带例子用合成数据，不下单、不读线上账户、不发邮件。结果用于研究和学习，不是投资建议。',
    roadmapTitle: '按可验证的交付阶段看，不是发布日期',
    roadmap: [
      [
        '让这版工作台更好上手',
        '离线命令行和本机 PostgreSQL 工作台现在就能试。接下来优先降低安装门槛，让第一次报告更容易跑出来、核对清楚。'
      ],
      [
        '把真实研究配置得明明白白',
        '真实模型是操作员显式配置的可选路径。扩展前，先把合成示例、自有资料、已经确认的结果区分清楚。'
      ],
      [
        '把财富规划和人生选择放在一起',
        '规划中：围绕自己选择的退休、储蓄或职业路径做长期情景比较，保留可复算基线，并说明差额从哪来。'
      ],
      [
        '换工具时，少重复介绍自己',
        '规划中：从其他助手带入长期偏好，先预览再确认；余额、交易和持仓仍须独立核对，不能用聊天记忆代替。'
      ]
    ],
    scenario: [
      '如果我有一年不存钱呢？',
      '未来试算的一个例子：对比两条现金流路径，指出是哪些月份改变了差额，并保持原方案不变。这项规划还不在当前试用里。'
    ],
    labLinks: ['工作台路线', '财富与人生提案', '记忆迁移提案'],
    readingTitle: '先读四篇',
    read: [
      [
        '从第一次提问到重新打开',
        '沿一次小研究找到原答、证据和可回读结果。想知道产品所谓的“可核对”具体是什么，先看这篇。'
      ],
      [
        '让模型、Agent 和服务各自升级',
        '看模型、执行编排和工具为何可以分别替换，及如何用两个 Worker 与真实 PostgreSQL 验证交接。发送服务是模拟的。'
      ],
      [
        '什么样的两次 Agent 运行，可以放在一起比较？',
        '区分同条件对照和有缺失的运行，别把没跑完整的结果当成基线。'
      ],
      [
        '从提示词到答案：六层能力全景',
        '从意图、权限和运行时一直画到工具、发布与界面。适合想读实现的人，不是试用的前置课程。'
      ]
    ],
    readingLink: '去技术站读原文 ↗'
  }
};
export const slugs = ['', 'product/', 'try/', 'roadmap/', 'reading/'];
export const chapters = [
  'open-etf-agent-verify-and-reopen-research',
  'agent-independent-evolution-panorama',
  'agent-comparison-eligible-pairs',
  '017-prompt-to-answer-six-layer-panorama-v3'
];

export const packages = { data: '1.3.0', eval: '0.4.0' };

export const copy = {
  en: {
    language: 'en',
    labels: ['Home', 'Product', 'Try it', 'Roadmap', 'Reading', 'Eval', 'Suite', 'Data'],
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
      ],
      [
        'How do we know an Agent answer is good?',
        'Start with six examples, then score a ten-question batch and see what still needs a reviewer.',
        'Fundlix Eval: offline demo and real-run evaluation'
      ],
      [
        'Agent Engineering Suite',
        'Open-source tools for developers working with coding agents. Coordinate edits, check what shipped and investigate failures from saved records. No Fundlix installation required.',
        'Engineering with AI'
      ],
      [
        'Where did this number come from?',
        'Fundlix Data keeps the date, unit and source with each observation. Try a public exchange rate, then check how a fund’s unit NAV differs from its closing price.',
        'Fundlix Data · @fundlix/data'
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
    evaluation: {
      demoTitle: 'Start with six cases, then try a ten-question batch',
      demoDetail:
        'Use an empty Node.js 22+ project. The standalone demo includes a pass, a failed criterion, a veto and three unscored cases. No Fundlix checkout or model key is needed.',
      batch: 'For the Fundlix integration, use a fresh output directory for ten synthetic CLI answers.',
      npm: 'View @fundlix/eval on npm',
      pilot: 'For a larger offline exercise, compare two candidate answers on 30 fictional finance tasks. The report prints as JSON.',
      sourceDemo: 'You can also run the same demo from source without installing dependencies.',
      results:
        'Open result.md for the criteria and verdicts, or result.json for machine-readable output, in the result directory printed by the command. These are synthetic answers. Even ten passes tell you nothing about whether an actual model ran or gave sound financial advice.',
      github: 'Open Fundlix Eval on GitHub',
      cases: 'Read the ten questions and rubrics',
      liveTitle: 'A real run is a different kind of evidence',
      steps: [
        'Before submitting, freeze the case, rubric version and exact question bytes. Run each case through your own authorized Fundlix CLI and keep the original run report private.',
        'Import the saved reports into Fundlix Eval. Missing, failed and pending answers stay unscored and remain in the denominator. Never infer model use or cost from the answer or score alone.',
        'For reasoning that exact rules cannot assess, the planned next step is a model judge against the frozen rubric. A person decides disagreements and ambiguous evidence, records the reason separately, and keeps the original answer intact.'
      ],
      realGuide: 'See how to score saved CLI reports',
      unavailableTitle: 'Not offered on this site',
      unavailable:
        'This page does not run your model, accept uploads or present a live leaderboard. The public Eval tool does not provide automatic model judging or a hosted human adjudication queue. The scoring rules check regressions, not investment suitability.',
      companionTitle: 'Build, run, and verify',
      companion:
        'Fundlix Data preserves sources. Fundlix turns research into reports, Eval checks saved answers, and Suite records how a change was verified.',
      product: 'Try Fundlix',
      suite: 'Explore Suite and its roadmap'
    },
    suite: {
      title: 'Agent Engineering Suite for developers',
      start: 'Try the local demo',
      scenarios: 'Four checks for a development team',
      demo: 'Check the evidence for one task',
      setup: 'From the repository root, run the commands below with Node.js 26.11.1–26.x. Each example reads local records. None connects to a server, deploys a build or retries a job.',
      snapshot: 'Sample release · fictional records',
      question: 'Did every service update?',
      states: ['Matches the build', 'Different revision', 'No receipt'],
      takeaway: 'Check the worker revision and ask for the scheduler receipt before confirming the rollout.',
      commands: [
        ['Who edits this file first?', 'Two writers both list src/store.mts. Agree who changes it first. The second writer can draft the export guide.', 'The sample calls the same comparison as the work command. Supply two declarations in a JSON array for your own check.'],
        ['Which build was deployed?', 'In the sample above, the web service matches the target, the worker runs a different revision and the scheduler has no receipt.', 'Look for match, different-revision and not-observed in the three service rows.'],
        ['Which jobs still need attention?', 'Three failed attempts belong to two production jobs. One passed a recheck. The other still needs a deployment.', 'Find report-42 under outstanding. Test jobs and unknown origins are counted separately.'],
        ['Is it safe to send the report again?', 'The saved report is readable, but delivery is uncertain. Check the outbox and the provider receipt before doing anything else.', 'The example returns retryAuthorized as false. It never sends the report.']
      ],
      inspect: 'Show command and expected result',
      input: 'View the example files',
      claims: 'Check contribution claims',
      wait: 'Measure review wait time',
      install: 'Install a Skill or plugin',
      scores: 'Two Stage runs both scored 9/10. They used different commits. The release example separates them and shows where the artifact digest and production receipts are missing.',
      caseLink: 'Inspect both runs',
      detail:
        'Two agents edit the same file. A worker still runs an old build. A saved report has no delivery receipt. Suite helps you decide what to check next in each case.',
      requirements:
        'Run from the Suite source checkout with Node.js 26 (26.11.1 or newer). The example needs no keys or npm install. It checks evidence structure; it does not judge the quality of the change.',
      distribution:
        'Use npm run pack:preview to package Spec Flow locally. The source demo works without the tarball. The Suite has no public npm release.',
      pass: 'An empty issues list means task 1.1 has a matching observation and local file. The flag structuralOnly is true. The content still needs a reviewer.',
      missing: 'What if the evidence disappears?',
      scratch: 'In a POSIX shell, copy only the change records into a fresh temporary directory. Leave check.txt in the original checkout.',
      failure: 'The expected exit code is 1. Look for task 1.1 in the diagnostic. The original files remain intact.',
      choose: 'Choose a module by question',
      groups: [
        ['What needs to change?', 'Clarify decisions, assign interface ownership and track the next step.', ['grilling', 'architecture', 'roadmap']],
        ['What supports the change?', 'Trace a task to its evidence, review the diff and record the decision.', ['spec-flow', 'code-review', 'history']],
        ['Who takes over?', 'Check the docs, assess remaining gaps and hand off the work.', ['docs-maintenance', 'maturity', 'workflow']]
      ],
      example: 'A real packaging failure',
      lesson: 'Fundlix had the Data Bridge in source, yet the Compose image omitted it. The fix checked the import inside the final image with the network disabled. This showed the package could load. A live provider and a production rollout each need separate evidence.',
      receipt: 'Read the Fundlix 1.4.4 release record',
      roadmap: 'Follow the Suite roadmap',
      next: 'The checkout includes the four commands above and nine independent modules. Two standalone examples cover contribution claims and time to first human review. Planned work includes comparing delays across releases and documenting use in two projects outside Fundlix.',
      board: 'View the roadmap and tasks',
      starter: 'Find a first issue',
      github: 'Open Agent Engineering Suite on GitHub',
      preview: 'Try the local package in an empty directory',
      explain: 'Read the engineering introduction',
      eval: 'Looking to score Agent answers? Go to Eval'
    },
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
    labels: ['首页', '产品能力', '试用与文档', '愿景与路线', '精选阅读', '评测', '研发套件', '数据层'],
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
      ],
      [
        '怎么知道 Agent 的回答真的变好了？',
        '先看六道离线样题，再读一批十题的评分结果，了解真实运行还要留下哪些证据。',
        'Fundlix Eval：离线试跑与真实评测'
      ],
      [
        'Agent 研发套件',
        '给和 AI 一起写代码的开发者。动手前看谁在改同一文件，发版时核对实际运行的版本，出故障后判断能否接着做。可以独立使用，无需安装 Fundlix。',
        'Agent Engineering Suite'
      ],
      [
        '这个数字从哪来？',
        'Fundlix Data 把日期、单位和出处留在每条记录里。先查一次公开汇率，再看如何区分基金单位净值和场内收盘价。',
        'Fundlix Data · @fundlix/data'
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
    evaluation: {
      demoTitle: '先看六种结果，再试十题批次',
      demoDetail:
        '在空的 Node.js 22+ 项目中运行独立示例。六道合成题里，一题通过、一题未达标、一题触发否决，另外三题因执行失败、等待中或缺少答复而未评分。无需安装 Fundlix，也不用模型密钥。',
      batch: '再用十份合成的 CLI 答复体验 Fundlix 批次评测。每次运行都要换一个新的输出目录。',
      npm: '在 npm 查看 @fundlix/eval',
      pilot: '想看两组答复的差异，可以运行 30 道虚构金融任务的离线对照。命令会输出 JSON 报告。',
      sourceDemo: '也可以直接下载源码，免装依赖跑同一组样题。',
      results:
        '命令会打印结果目录。打开 result.md 看每题按什么规则得分，也可读 result.json 做对比。就算十题全过，也只说明这份合成样例过了规则，不能证明真实模型跑过或给出了可靠的理财判断。',
      github: '在 GitHub 查看 Fundlix Eval',
      cases: '查看十道样题与评分规则',
      liveTitle: '真测从保留原答开始',
      steps: [
        '发题前，先固定题目、评分规则版本和问题原文。经自己授权的 Fundlix CLI 逐题真跑，原始报告留在本机。',
        '把保存的报告交给 Fundlix Eval。缺失、失败、等待中的题仍留在总数里，标为未评分，不记 0 分。有没有实际调用、用了多少，都不能从答复或分数推算。',
        '精确规则判不了的推理，计划再让模型按固定规则给理由。遇到判分冲突或证据不清，由人裁决、单独记理由，不改原答。'
      ],
      realGuide: '查看如何给已有 CLI 报告评分',
      unavailableTitle: '目前没有上线什么？',
      unavailable:
        '本站不代跑模型，不收报告上传，也没有实时排行榜。公开 Eval 尚不提供自动模型判分或在线人工复核队列。规则用于发现回归，不判断投资建议是否适合某个人。',
      companionTitle: '从数据出处到工程验收',
      companion:
        'Fundlix Data 保留数据出处，Fundlix 生成研究报告，Eval 核对保存的回答，Suite 记录工程改动的规格和验证过程。',
      product: '去试用 Fundlix',
      suite: '了解研发套件'
    },
    suite: {
      title: '给开发者的 Agent 研发套件',
      start: '本地试用',
      scenarios: '研发中常遇到的四个问题',
      demo: '先查一条已完成任务的证据',
      setup: '在 Suite 仓库根目录，用 Node.js 26.11.1–26.x 运行下列示例。命令只读本地记录，不会连接服务器、部署版本或重试任务。',
      snapshot: '发布核对 · 虚构样例',
      question: '发版后，三个服务都更新了吗？',
      states: ['与目标版本一致', '与目标版本不同', '缺少运行记录'],
      takeaway: '先核对 Worker 的版本，再补查定时服务的运行记录，才能判断这次发布是否完成。',
      commands: [
        ['谁先改这份代码？', '两个 Agent 都要改 src/store.mts。先约定由谁改共享文件，另一方可以先写导出文档。', '样例调用与 work 命令相同的比较逻辑。核对自己的任务时，把两份文件清单和负责人等信息放在同一个 JSON 数组里。'],
        ['实际运行的是哪一版？', '在页首样例里，网页服务已更新，后台进程还在用另一版，定时服务缺少记录。', '逐项查看 match、different-revision 和 not-observed，分别代表匹配、版本不同和未观察到。'],
        ['哪些工单还没解决？', '三次失败来自两张生产工单。一张已复核通过，另一张有了修复，仍在等部署。', '在 outstanding 里找到 report-42。测试工单和来源不明的记录分开统计。'],
        ['报告能再发一次吗？', '旧报告可以读回，但还不知道上次有没有发出去。先核对发件记录和服务商回执，避免重复投递。', '结果中的 retryAuthorized 为 false。示例不会发送报告。']
      ],
      inspect: '展开命令与预期结果',
      input: '查看样例文件',
      claims: '核对开源任务认领',
      wait: '计算首次人工评审等待时间',
      install: '安装独立 Skill 或插件',
      scores: '这个版本的两次预发评测都是 9/10，对应的却是两次不同的提交。Suite 能区分两份记录，并指出公开材料中缺少的制品摘要和生产运行记录。',
      caseLink: '对照两次预发记录',
      detail:
        '两个 Agent 同时改一份代码，发版后有服务还在跑旧版本，报告已生成却查不到投递结果。遇到这些情况，可以用 Suite 核对已有记录，决定下一步该查什么。',
      requirements:
        '在 Suite 源码目录用 Node.js 26（至少 26.11.1）直接跑。不用密钥，不用 npm install。它检查证据结构是否齐全，不替评审人判断改动质量。',
      distribution:
        '想试安装，可以用 npm run pack:preview 把 Spec Flow 打成本地包。源码示例无需打包。Suite 暂未在 npm 公开发布。',
      pass: 'issues 为空，说明任务 1.1 能对应到观察记录和本地文件。structuralOnly 为 true，证据的内容仍需人来判断。',
      missing: '如果证据文件缺失，会发生什么？',
      scratch: '在 POSIX 终端中，只复制变更记录到新的临时目录。原仓库里的 check.txt 保持原样。',
      failure: '预期退出码为 1。诊断会指出任务 1.1 缺少本地证据。原仓库不受影响。',
      choose: '从手上的问题选模块',
      groups: [
        ['这次改什么？', '把方案问清楚，确认接口归属，排出下一步。', ['grilling', 'architecture', 'roadmap']],
        ['凭什么说改好了？', '从任务找到证据，审查代码，留下决策理由。', ['spec-flow', 'code-review', 'history']],
        ['换人后怎么继续？', '核对文档、找出仍需补证的能力、交接未完成的工作。', ['docs-maintenance', 'maturity', 'workflow']]
      ],
      example: '一次真实的漏打包',
      lesson: 'Fundlix 源码里已有 Data Bridge，Compose 镜像却漏装了它。修复时，开发者在断网的成品容器里直接导入模块，确认它能加载。要证明数据源可用、生产环境已切换，还得分别取证。',
      receipt: '查看 Fundlix 1.4.4 发版记录',
      roadmap: 'Suite 接下来做什么？',
      next: '源码已包含四个检查命令、九个独立模块，还有认领核对和首次人工评审等待时间两个社区示例。接下来计划比较不同版本的等待和返工时间，并在 Fundlix 以外的两个项目中验证可复用性。',
      board: '查看路线图与任务',
      starter: '找一项新人任务',
      github: '在 GitHub 查看 Agent Engineering Suite',
      preview: '按说明在空目录试装本地包',
      explain: '去技术站看完整介绍',
      eval: '想给 Agent 答案评分？去评测页'
    },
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
export const slugs = ['', 'product/', 'try/', 'roadmap/', 'reading/', 'eval/', 'suite/', 'data/'];
export const navOrder = [0, 1, 7, 5, 6, 2, 3, 4];
export const chapters = [
  'open-etf-agent-verify-and-reopen-research',
  'agent-independent-evolution-panorama',
  'agent-comparison-eligible-pairs',
  '017-prompt-to-answer-six-layer-panorama-v3'
];


export const matrix = {
  en: {
    title: 'The Fundlix ecosystem',
    relation: 'Start with a dated observation, trace it through a report, then evaluate the saved answer. Suite helps developers document and verify changes across the projects. Each tool runs independently.',
    roles: [
      ['Data layer', 'Check a value against its source, date and unit.', 'Try @fundlix/data'],
      ['Research workspace', 'Follow a claim back to its evidence and reopen the report.', 'Explore the workspace'],
      ['Evaluation', 'Score saved answers and inspect the differences between runs.', 'Try @fundlix/eval'],
      ['Developer toolkit', 'Coordinate coding agents, check deployed versions and investigate failures.', 'Explore four checks']
    ],
    package: packages.data + ' on npm',
    github: 'View the source',
    npm: 'View @fundlix/data on npm',
    custom: 'Use your own data',
    customHint: 'Export a sample, then replace the observations with a local JSON array. Each row keeps its own source. Omit --source to use the original sample again.',
    install: 'Install Fundlix Data from npm',
    installHint: 'Use Node.js 24.24.0 and npm in an empty project. The package has no runtime dependencies. Once installed, the ETF example runs offline.',
    offline: 'The example reports a unit NAV of 1.2345 and a separate closing price of 1.3200 for the same ETF and day. The default query selects NAV. Neither number is a live quote.',
    live: 'Check a real observation without a key',
    liveHint: 'From the consumer directory, ask the Bank of Canada for CAD per US dollar. Then compare USD per euro through two channels that publish the same ECB reference rate.',
    example: 'Reference observations · 16 Dec 2026',
    note: 'These dated observations were checked on 19 Dec 2026. The two European channels share one fixing. Missing dates stay missing.',
    funds: 'Which fund number do you need?',
    types: [
      ['Unit NAV', 'Match the fund, share class, currency and valuation day. With personal HiThink access you can query a month of values. An undated snapshot cannot establish a valuation date.'],
      ['Exchange close', 'The existing Fundlix Wind tool reads unadjusted closes for listed funds. It requires your own entitlement. A close cannot fill a gap in NAV.'],
      ['Disclosed holdings', 'Check the reporting period and publication date. A top holdings list is partial. A historical view excludes disclosures that were late or could not be dated.']
    ],
    guide: 'Provider setup and usage',
    status: 'What is ready for 2.0?',
    progress: 'Fundlix installs Data by default as an optional dependency. Check the host lockfile for its version. In the Fundlix checkout, run npm run data for the offline example. In one authorized comparison, the HiThink unit NAV for share class 110020 A on 18 Dec 2026 matched the manager’s disclosure to four decimals. This check covered one date and no model answer.',
    comparison: 'See the dated comparison',
    roadmap: 'Track the data roadmap',
    receipt: 'Check the installation tests'
  },
  zh: {
    title: 'Fundlix 产品矩阵',
    relation: '从一条有出处的数据开始，在工作台生成研究报告，再用 Eval 复核保存的回答。开发者可以用 Suite 记录和验证各项目的改动。四个工具都能单独使用。',
    roles: [
      ['数据层', '核对数值的来源、日期和单位，区分净值与成交价。', '试用 @fundlix/data'],
      ['研究工作台', '从报告里的结论回到原始证据，随时重开研究结果。', '查看工作台'],
      ['评测工具', '给保存的回答评分，查看两次运行的差异。', '试用 @fundlix/eval'],
      ['研发套件', '协调多个 Agent 的改动，核对发版结果，排查故障与重复投递风险。', '看四个实用场景']
    ],
    package: packages.data + ' 已在 npm 发布',
    github: '查看独立仓库',
    npm: '在 npm 查看 @fundlix/data',
    custom: '换成自己的数据',
    customHint: '先导出样例。将自己的记录按 observations 的格式保存为本地 JSON 数组，每条保留出处。去掉 --source 即可恢复样例。',
    install: '从 npm 安装 Fundlix Data',
    installHint: '在空目录中使用 Node.js 24.24.0 和 npm。数据包没有运行时依赖。安装后，无需联网或密钥就能运行 ETF 样例。',
    offline: '同一只 ETF、同一天，样例里的单位净值是 1.2345，场内收盘价是 1.3200。默认查询返回单位净值。两个数都来自合成样例。',
    live: '免 Key 核对一条真实数据',
    liveHint: '在刚建好的目录里，先查加拿大央行公布的美元兑加元参考汇率。第二条命令会从欧洲央行和德国联邦银行分别查询同一笔欧元参考汇率。',
    example: '历史参考汇率 · 2026 年 12 月 16 日',
    note: '这些数值核对于 2026 年 12 月 19 日。两个欧洲渠道采用同一份欧洲央行定盘数据。遇到缺失日期，程序会保留缺值。',
    funds: '查基金时，该用哪个数字？',
    types: [
      ['场外单位净值', '先对齐基金代码、份额、币种和净值日。持有同花顺授权可查近一个月的记录。没有日期的快照只能提示更新。'],
      ['场内收盘价', 'Fundlix 现有的 Wind 工具可按本人授权读取场内基金未复权收盘价。遇到净值缺失，保留缺值。'],
      ['披露持仓', '先看报告期，再看披露日。重仓名单只覆盖部分持仓。历史复盘会排除当时尚未披露或披露日期不明的记录。']
    ],
    guide: '查看数据源配置与用法',
    status: '数据层离 2.0 还有多远？',
    progress: 'Fundlix 默认安装 Data 这个可选依赖，随应用安装的版本以锁文件为准。在 Fundlix 源码目录运行 npm run data 可试用离线样例。一次获授权的核对显示，110020 A 类在 2026 年 12 月 18 日的单位净值，同花顺与基金管理人披露值保留四位小数后一致。此次仅核对一个份额、一个日期，未评测模型回答。',
    comparison: '查看这次净值核对记录',
    roadmap: '跟踪数据层路线图',
    receipt: '查看安装验证步骤'
  }
};

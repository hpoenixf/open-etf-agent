import assert from 'node:assert/strict';
import { retirementExample } from './retirement.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chapters, copy, matrix, navOrder, packages, slugs } from './content.mjs';
import { checkedIvvDisclosure, feePercentage, ivvEvidenceId, ivvRoute } from './ivv-disclosure.mjs';

const root = fileURLToPath(new URL('public/', import.meta.url));
const canonical = 'https://hpoenixf.com/fundlix/';
const repository = 'https://github.com/hpoenixf/fundlix';
const evalRepository = 'https://github.com/hpoenixf/fundlix-eval';
const suiteRepository = 'https://github.com/hpoenixf/agent-engineering-suite';
const blob = repository + '/blob/main/';
const articleSite = 'https://hpoenixf.com/eff-agent-article/';
const check = process.argv[2] === '--check';
const esc = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (c) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
      })[c]
  );
const text = esc;
const link = (href, label, cls = '') =>
  '<a href="' +
  esc(href) +
  '"' +
  (cls ? ' class="' + esc(cls) + '"' : '') +
  '>' +
  text(label) +
  '</a>';
const para = (s) => '<p>' + text(s) + '</p>';
const cols = (cards, three = false) =>
  '<div class="cards' + (three ? ' three' : '') + '">' + cards.join('') + '</div>';
const heading = (s) => '<h2>' + text(s) + '</h2>';
const section = (s, body, id = '') =>
  '<section class="section"' +
  (id ? ' id="' + esc(id) + '"' : '') +
  '>' +
  heading(s) +
  body +
  '</section>';
const tag = (s, type = '') =>
  '<span class="tag' + (type ? ' ' + esc(type) : '') + '">' + text(s) + '</span>';
const card = (title, detail, tail = '', badge = '') =>
  '<article class="card">' +
  badge +
  '<h3>' +
  text(title) +
  '</h3>' +
  para(detail) +
  tail +
  '</article>';
const list = (items, cls = '') =>
  '<ol' +
  (cls ? ' class="' + cls + '"' : '') +
  '>' +
  items.map((v) => '<li><span>' + text(v) + '</span></li>').join('') +
  '</ol>';
const code = (s) => '<pre><code>' + text(s) + '</code></pre>';
const picture = (imgPath, s) =>
  '<aside class="art"><img src="' +
  esc(imgPath) +
  '" alt="' +
  esc(s) +
  '" width="1254" height="1254" fetchpriority="high"><span class="art-label">' +
  text(s) +
  '</span></aside>';
const highlighted = (label, title, detail) =>
  '<aside class="highlight"><div class="eyebrow">' +
  text(label) +
  '</div><h3>' +
  text(title) +
  '</h3>' +
  para(detail) +
  '</aside>';
const path = (lang, i) => (lang === 'zh' ? 'zh-CN/' : '') + slugs[i];
const url = (lang, i) => canonical + path(lang, i);
const parentPrefix = (lang, i) => '../'.repeat(Number(lang === 'zh') + Number(i > 0));
const local = (lang, i, destLang, dest) => parentPrefix(lang, i) + path(destLang, dest) || './';
const guide = (filename) => blob + filename;
const tech = (lang, slug) =>
  articleSite + (lang === 'en' ? 'en/' : '') + (slug ? 'articles/' + slug : 'open-etf-agent');
const localeCode = (lang) => copy[lang].language;
const overviewName = 'overview.txt';
const overviewLabel = (lang) => (lang === 'zh' ? '阅读纯文本产品说明' : 'Read the plain-text product overview');

function overview(lang) {
  const c = copy[lang];
  return [
    'Fundlix · ' + c.headings[0][0],
    '',
    c.headings[0][1],
    '',
    c.proofTitle,
    ...c.proof.map((step) => '- ' + step),
    '',
    c.demoLine,
    c.limits,
    '',
    matrix[lang].title,
    matrix[lang].relation,
    ...projects.map(([, name], j) => name + ' · ' + matrix[lang].roles[j][1]),
    '@fundlix/data · ' + matrix[lang].package,
    installPackage('data'),
    installPackage('eval'),
    '',
    c.suite.title,
    ...c.suite.commands.map(([title], j) => '- ' + suiteTasks[j][0] + ' · ' + title),
    suiteRepository,
    '',
    ...navOrder.map((i) => c.labels[i] + ': ' + url(lang, i)),
    c.github + ': ' + repository,
    ''
  ].join('\n');
}

const formatIvv = (lang) =>
  lang === 'zh' ? '免安装：核对 IVV 费用原表 →' : 'No setup: verify the IVV fee →';

function ivvExample(lang) {
  const isZh = lang === 'zh';
  const { filingDate, accession, sourceUrl, rows, cited, excerptSha256 } = checkedIvvDisclosure();
  const value = feePercentage(cited.bps);
  const caption = isZh
    ? '年度运营费用 · SEC 公开披露原表节录'
    : 'Annual fund operating expenses · selected SEC filing rows';
  const proofLink = link(
    '#' + ivvEvidenceId,
    isZh ? '点回原表：' + value + ' 在哪一行？' : 'Find ' + value + ' in the source table',
    'button'
  );
  const sourceLabel = isZh ? '在 SEC 查看原始披露 ↗' : 'Open original filing on SEC ↗';
  const sourceLink = sourceUrl + '#:~:text=' + encodeURIComponent(cited.english);
  const table =
    '<table class="filing-table"><caption>' +
    text(caption) +
    '</caption><thead><tr><th scope="col">' +
    text(isZh ? '原表项目' : 'Filing line') +
    '</th><th scope="col">' +
    text(isZh ? '年费率' : 'Annual rate') +
    '</th></tr></thead><tbody>' +
    rows
      .map(
        (row) =>
          '<tr id="' +
          esc(row.key) +
          '"' +
          (row.key === ivvEvidenceId ? ' tabindex="-1"' : '') +
          '><th scope="row">' +
          (isZh
            ? text(row.chinese) + '<br><small lang="en">' + text(row.english) + '</small>'
            : text(row.english)) +
          '</th><td>' +
          text(feePercentage(row.bps)) +
          '</td></tr>'
      )
      .join('') +
    '</tbody></table>';
  return section(
    isZh ? 'IVV 的 0.03%，原文写在哪？' : 'Where does IVV disclose 0.03%?',
    para(
      isZh
        ? '在 ' +
            filingDate +
            ' 的简式招募说明书中，IVV 披露的年度运营费用合计为 ' +
            value +
            '（' +
            cited.bps +
            ' 个基点）。管理费一行刚好是同样的数字，所以下面直接定位到合计。'
        : 'In its ' +
            filingDate +
            ' summary prospectus, IVV disclosed total annual operating expenses of ' +
            value +
            ' (' +
            cited.bps +
            ' basis points). The management fee matches, so the citation points to the total line, not just the number.'
    ) +
      '<p>' +
      proofLink +
      '</p>' +
      table +
      '<p>' +
      link(sourceLink, sourceLabel) +
      ' · ' +
      text(filingDate + ' · 497K · ' + accession) +
      '</p>' +
      para(
        isZh
          ? '这是固定日期的静态样例，不是当前报价、交易费用或实时模型输出。'
          : 'This is a dated, static example, not a current quote, a trading cost, or a live model run.'
      ) +
      '<details><summary>' +
      text(isZh ? '查看样例来源与生成方式' : 'How this example was produced') +
      '</summary>' +
      para(
        isZh
          ? '人工核对 SEC 原表的三个条目，构建时生成静态页面。以下是规范化摘录的 SHA-256，不是原始 HTML 文件的指纹。'
          : 'Three lines were transcribed from the SEC filing and rendered at build time. This SHA-256 is for the normalized excerpt, not the original HTML file.'
      ) +
      '<p><code class="filing-digest">' +
      text(excerptSha256) +
      '</code></p></details>',
    ivvRoute
  );
}

function intro(c, i) {
  const [title, description, label] = c.headings[i];
  return (
    '<div class="intro"><div class="shell"><div class="eyebrow' + (i === 7 ? ' package-name' : '') + '">' +
    text(label) +
    '</div><h1>' +
    text(title) +
    '</h1>' +
    para(description) +
    '</div></div>'
  );
}

const dataRepository = repository + '-data';
const dataRevision = 'v' + packages.data;
const evalRevision = 'v' + packages.eval;
const installPackage = (name) => 'npm install --save-exact @fundlix/' + name + '@' + packages[name];
const projects = [
  [7, 'Fundlix Data', 'M4 6c0-5 16-5 16 0s-16 5-16 0v12c0 5 16 5 16 0V6M4 12c0 5 16 5 16 0'],
  [1, 'Fundlix', 'M4 3h12v6M4 3v18h9M8 8h4M8 12h2M20 15a4 4 0 1 1-8 0 4 4 0 1 1 8 0M19 18l3 3'],
  [5, 'Fundlix Eval', 'M3 21h18M6 17v-6m6 6V8m6 9v-3M13 4l3 3 5-5'],
  [6, 'Agent Engineering Suite', 'M3 3h7v7H3zM14 14h7v7h-7zM3 14h7v7H3zM14 6h7m-3.5-3.5v7']
];

function productMatrix(lang, i) {
  const m = matrix[lang];
  const cells = projects.map(([target, name, icon], j) => {
    const [role, task, action] = m.roles[j];
    return '<a class="project" href="' + local(lang, i, lang, target) + (target === 1 ? '#capabilities' : '') + '">' +
      '<span class="role"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + icon + '"/></svg>' +
      text(role) + '</span><strong>' + name + '</strong><span>' + text(task) +
      '</span><span class="go">' + text(action) + ' <span aria-hidden="true">→</span></span></a>';
  });
  return section(m.title, para(m.relation) + '<div class="projects">' + cells.join('') + '</div>', 'ecosystem');
}

function dataPage(lang, inner) {
  const m = matrix[lang];
  const zh = lang === 'zh';
  const guide = dataRepository + '/blob/' + dataRevision + (zh ? '/CONNECT.zh-CN.md' : '/CONNECT.md');
  const day = '2026-12-16';
  const period = '?startPeriod=' + day + '&endPeriod=' + day + '&format=';
  const sources = [
    ['Bank of Canada', 'https://www.bankofcanada.ca/valet/observations/FXUSDCAD/json?start_date=' + day + '&end_date=' + day, '1 USD', '1.4470 CAD'],
    ['ECB', 'https://data-api.ecb.europa.eu/service/data/EXR/D.USD.EUR.SP00.A' + period + 'csvdata', '1 EUR', '1.0704 USD'],
    ['Bundesbank', 'https://api.statistiken.bundesbank.de/rest/data/BBEX3/D.USD.EUR.BB.AC.000' + period + 'csv', '1 EUR', '1.0704 USD']
  ];
  const table = '<figure class="rates"><figcaption>' + text(m.example) + '</figcaption>' +
    sources.map(([name, href, base, value]) => '<div>' + link(href, name + ' ↗') +
      '<span>' + base + '</span><strong>' + value + '</strong></div>').join('') +
    '<small>' + text(m.note) + '</small></figure>';
  const install = [
    'npm init -y',
    installPackage('data'),
    'npx fundlix-data'
  ];
  return [
    intro(copy[lang], 7),
    section(m.install, '<div class="split"><div>' + tag(m.package) +
      para(m.installHint) + code(install.join('\n')) + para(m.offline) + '</div>' +
      '<div>' + table + '<p class="actions">' + link('https://www.npmjs.com/package/@fundlix/data', m.npm, 'button primary') +
      link(dataRepository, m.github, 'button') +
      link('https://www.npmjs.com/org/fundlix', '@fundlix ↗', 'button') + '</p></div></div>', 'install') +
    section(m.custom, para(m.customHint) +
      code('npx fundlix-data --example > sample.json\n' +
        'node -e "console.log(JSON.stringify(require(\'./sample.json\').observations))" > rows.json\n' +
        'npx fundlix-data --input sample.json --source rows.json --from 2028-02-28'), 'custom-source') +
    section(m.live, para(m.liveHint) + code('npx fundlix-data boc-usd-cad --on ' + day +
      '\nnpx fundlix-data check-eur-usd --on ' + day), 'reference-rates') +
    section(m.funds, cols(m.types.map(([name, detail]) => card(name, detail)), true) +
      '<p class="actions">' + link(guide, m.guide + ' →') + '</p>', 'metrics') +
    section(m.status, para(m.progress) + '<p class="actions">' +
      link(dataRepository + '/issues/7', m.comparison) + link(repository + '/issues/481', m.roadmap) + link(dataRepository + '/blob/' + dataRevision + '/RELEASE.md', m.receipt) +
      link(inner(0) + '#ecosystem', m.title + ' →') + '</p>', 'release')
  ];
}

const suiteTasks = [
  ['work', 'work-overlap', 'node examples/work-overlap/example.mjs'],
  ['release', 'release-evidence', 'node bin/agent-engineering-suite.mjs release examples/release-evidence/example.json'],
  ['incident', 'ops', 'node bin/agent-engineering-suite.mjs incident examples/ops/window.json'],
  ['recovery', 'ops', 'node bin/agent-engineering-suite.mjs recovery examples/ops/restart.json']
];

function suiteIntro(c) {
  const [title, description, label] = c.headings[6];
  const s = c.suite;
  const services = ['Web', 'Worker', 'Scheduler'].map((name, j) =>
    '<div><dt>' + name + '</dt><dd>' + text(s.states[j]) + '</dd></div>'
  ).join('');
  return '<div class="intro"><div class="shell suite-intro"><div><div class="eyebrow">' +
    text(label) + '</div><h1>' + text(title) + '</h1>' + para(description) +
    '<div class="actions">' + link('#quick-demo', s.start, 'button primary') +
    link('#suite-commands', s.scenarios, 'button') + '</div></div>' +
    '<aside class="suite-snapshot"><small>' + text(s.snapshot) + '</small><h2>' +
    text(s.question) + '</h2><dl>' + services + '</dl>' + para(s.takeaway) + '</aside></div></div>';
}

function suiteExamples(s) {
  return cols(s.commands.map(([question, detail, result], j) => {
    const [command, directory, example] = suiteTasks[j];
    return card(question, detail,
      '<details><summary>' + text(s.inspect) + '</summary>' + code(example) +
      para(result) + '<p>' + link(suiteRepository + '/tree/main/examples/' + directory, s.input + ' →') +
      '</p></details>', tag(command));
  }));
}

function pageContent(lang, i) {
  const c = copy[lang];
  const isZh = lang === 'zh';
  const inner = (dest) => local(lang, i, lang, dest);
  const workspace = guide((isZh ? 'README.zh-CN.md' : 'README.md') + '#try-workspace');
  const setup = guide((isZh ? 'README.zh-CN.md' : 'README.md') + '#quickstart');
  const bundleGuide = guide(
    isZh
      ? 'docs/financial-report.md#先跑完整用户路径'
      : 'docs/financial-report.en.md#run-the-offline-example'
  );
  const recovered = guide('docs/offline-report-bundle.md');
  const localGuide = guide('docs/local-gui.md#start');
  const liveGuide = guide('docs/local-gui-live.md');
  const upgradeGuide = guide(isZh ? 'docs/upgrade-guide.zh-CN.md' : 'docs/upgrade-guide.md');
  const latest = repository + '/releases/latest';
  const issues = repository + '/issues/new/choose';
  const story = c.scenario;

  if (i === 7) return dataPage(lang, inner);
  if (i === 0) {
    const [title, description] = c.headings[0];
    const hero =
      '<div class="hero"><div class="shell hero-layout"><div><div class="eyebrow">' +
      text(c.about) +
      '</div><h1>' +
      text(title) +
      '</h1>' +
      para(description) +
      '<div class="actions">' +
      link(inner(2), c.cta[0], 'button primary') +
      link(inner(1), c.cta[1], 'button') +
      link(inner(2) + '#' + ivvRoute, formatIvv(lang), 'button') +
      '</div><small>' +
      text(c.demoLine) +
      '</small><p>' + link(overviewName, overviewLabel(lang)) + '</p></div>' +
      picture(parentPrefix(lang, i) + 'assets/xiaoling.png', c.mascot) +
      '</div></div>';
    const home = section(
      c.homeTitle,
      cols(
        c.homeChoices.map(([title2, detail, cta], j) =>
          card(title2, detail, '<p>' + link(inner(j + 1), cta + ' →') + '</p>')
        ),
        true
      ),
      'try'
    );
    const proof = section(
      c.proofTitle,
      '<div class="split"><div>' +
        list(c.proof, 'protocol') +
        para(c.proofHint) +
        '</div>' +
        highlighted(c.stage[2], story[0], story[1]) +
        '</div><p>' +
        link(inner(2) + '#verify', c.verifyTitle + ' →') +
        '</p>',
      'verify'
    );
    const operate = section(
      c.operateTitle,
      '<p>' +
        link(inner(2) + '#operate', c.labels[2]) +
        ' · ' +
        link(latest, isZh ? 'GitHub 正式发布' : 'GitHub releases') +
        ' · ' +
        link(inner(6), c.evaluation.suite) +
        '</p>',
      'operate'
    );
    const limits = section(c.limitsTitle, para(c.limits), 'limits');
    return [hero, productMatrix(lang, i) + home + proof + operate + limits];
  }

  if (i === 1) {
    const links = [
      workspace,
      bundleGuide,
      guide('engineering/acceptance/ishares-etf-comparison/README.md'),
      setup
    ];
    const label = isZh ? '看官方步骤' : 'See the official guide';
    return [
      intro(c, i),
      productMatrix(lang, i) + section(
        c.currentTitle,
        cols(
          c.features.map(([title, detail], j) =>
            card(title, detail, '<p>' + link(links[j], label + ' →') + '</p>', tag(c.stage[0]))
          )
        ),
        'capabilities'
      ) +
        section(
          c.optionalTitle,
          highlighted(c.stage[1], c.optionalTitle, c.optional) +
            '<p class="actions">' +
            link(liveGuide, isZh ? '配置真实研究' : 'Configure live research') +
            ' · ' +
            link(inner(2), c.cta[0]) +
            '</p>'
        ) +
        section(
          c.suite.title,
          para(c.suite.detail) +
            '<p class="actions">' +
            link(inner(6), c.evaluation.suite, 'button primary') +
            link(inner(6) + '#suite-commands', c.suite.scenarios, 'button') +
            link(inner(5), c.suite.eval) +
            '</p>',
          'developer-suite'
        )
    ];
  }

  if (i === 2) {
    const b = c.browser;
    const t = c.terminal;
    const cli = [
      'git clone https://github.com/hpoenixf/fundlix.git',
      'cd fundlix',
      'npm ci --ignore-scripts --no-audit --no-fund',
      'npm run build',
      'npm run agent -- --case document-compare'
    ].join('\n');
    const links =
      '<nav class="jump" aria-label="' +
      esc(isZh ? '本页目录' : 'On this page') +
      '">' +
      [ivvRoute, 'retirement', 'try', 'verify', 'operate', 'limits']
        .map((id, j) =>
          link(
            '#' + id,
            [
              isZh ? '免安装体验' : 'No-setup demo',
              isZh ? '停存一年' : 'Pause saving',
              c.trialTitle,
              c.verifyTitle,
              c.operateTitle,
              c.limitsTitle
            ][j]
          )
        )
        .join('') +
      '</nav>';
    const localhost = link('http://127.0.0.1:19876', '127.0.0.1:19876');
    const workspaceDetails =
      '<p>' +
      text(b[2]).replace('127.0.0.1:19876', localhost) +
      '</p><p>' +
      link(workspace, b[3] + ' →') +
      '</p>';
    const cliDetails =
      para(t[2]) +
      '<p>' +
      link(setup, t[3]) +
      ' · ' +
      link(latest, isZh ? '正式 GitHub 发布' : 'Latest GitHub release') +
      '</p>';
    return [
      intro(c, i),
      links +
        ivvExample(lang) +
        retirementExample(lang, local(lang, i, isZh ? 'en' : 'zh', i)) +
        section(
          c.trialTitle,
          cols([
            card(
              b[0],
              b[1],
              code('docker compose up --build --wait') + workspaceDetails,
              tag(isZh ? '浏览器' : 'Browser')
            ),
            card(t[0], t[1], code(cli) + cliDetails, tag(isZh ? '命令行' : 'Terminal'))
          ]),
          'try'
        ) +
        section(
          c.verifyTitle,
          list(c.verify, 'protocol') +
            '<p>' +
            link(bundleGuide, c.bundle) +
            ' · ' +
            link(recovered, c.recover) +
            '</p>',
          'verify'
        ) +
        section(
          c.operateTitle,
          list(c.operating) +
            '<p>' +
            [
              link(localGuide, isZh ? '本机工作台' : 'Local workspace'),
              link(liveGuide, isZh ? '真实模型配置' : 'Live model setup'),
              link(upgradeGuide, isZh ? '升级指南' : 'Upgrade guide'),
              link(issues, isZh ? '报告问题' : 'File an issue')
            ].join(' · ') +
            '</p>',
          'operate'
        ) +
        section(c.limitsTitle, para(c.limits), 'limits')
    ];
  }

  if (i === 3) {
    const roadmapLinks = [
      repository + '/milestone/4',
      liveGuide,
      repository + '/issues/274',
      repository + '/issues/305'
    ];
    return [
      intro(c, i),
      section(matrix[lang].status, para(matrix[lang].progress) +
        link(inner(7) + '#release', matrix[lang].roadmap + ' →'), 'data-roadmap') +
      section(c.suite.roadmap, para(c.suite.next) +
        link(inner(6) + '#suite-roadmap', c.suite.board + ' →'), 'engineering-roadmap') +
      section(
        c.roadmapTitle,
        cols(
          c.roadmap.map(([title, detail], j) => {
            const stage = Math.min(j, 2);
            return card(
              title,
              detail,
              '<p>' +
                link(roadmapLinks[j], isZh ? '看范围与进度 →' : 'See scope and status →') +
                '</p>',
              tag(c.stage[stage], ['', 'pilot', 'planned'][stage])
            );
          })
        )
      ) +
        section(
          isZh ? '一个计划支持的例子' : 'One scenario we want to support',
          highlighted(c.stage[2], story[0], story[1])
        )
    ];
  }

  if (i === 5) {
    const e = c.evaluation;
    const cliGuide = isZh ? 'docs/cli.zh-CN.md' : 'docs/cli.md';
    const savedReports = isZh ? '直接评测-fundlix-cli-运行结果' : 'score-a-fundlix-cli-report';
    return [
      intro(c, i),
      section(
        e.demoTitle,
        para(e.demoDetail) +
          code(installPackage('eval') + '\nnpx fundlix-eval') +
          para(e.batch) + code('npx fundlix-eval batch demo demo-cli-batch') +
          para(e.results) + para(e.pilot) + code('npx fundlix-eval pilot demo') +
          '<p class="actions">' + link('https://www.npmjs.com/package/@fundlix/eval', e.npm, 'button primary') + '</p>' +
          para(e.sourceDemo) +
          code(
            'git clone --branch ' + evalRevision + ' ' + evalRepository + '.git\n' +
            'cd fundlix-eval\n' +
            'npm run demo:batch'
          ) +
          '<p class="actions">' +
          link(evalRepository, e.github, 'button') +
          link(evalRepository + '/blob/' + evalRevision + '/examples/native/v1.4-cli-cases-v2.json', e.cases, 'button') +
          '</p>',
        'offline-demo'
      ) +
        section(
          e.liveTitle,
          list(e.steps, 'protocol') +
            '<p>' + link(evalRepository + '/blob/' + evalRevision + '/' + cliGuide + '#' + savedReports, e.realGuide) + '</p>',
          'real-runs'
        ) +
        section(e.unavailableTitle, para(e.unavailable), 'not-live') +
        section(
          e.companionTitle,
          para(e.companion) +
            '<p class="actions">' +
            link(inner(2), e.product) +
            link(inner(6), e.suite) +
            '</p>',
          'companions'
        )
    ];
  }

  if (i === 6) {
    const s = c.suite;
    const modules = s.groups.map(([title, detail, names]) =>
      card(title, detail, '<ul>' + names.map((name) => '<li>' +
        link(suiteRepository + '/blob/main/skills/aes-' + name + '/SKILL.md', name) + '</li>').join('') + '</ul>')
    );
    return [
      suiteIntro(c),
      section(
        s.demo,
        para(s.requirements) +
          code(
            'git clone ' + suiteRepository + '.git\n' +
            'cd agent-engineering-suite\n' +
            'node bin/agent-engineering-suite.mjs demo'
          ) +
          para(s.pass) +
          '<details><summary>' + text(s.missing) + '</summary>' + para(s.scratch) +
          code([
            'scratch=$(mktemp -d) &&',
            '  cp -R skills/aes-spec-flow/toolkit/examples/changes "$scratch/" &&',
            '  node bin/agent-engineering-suite.mjs evidence lint --root "$scratch" --changes-dir changes --change example --stage apply'
          ].join('\n')) + para(s.failure) + '</details>',
        'quick-demo'
      ) +
        section(s.scenarios, para(s.setup) + suiteExamples(s), 'suite-commands') +
        section(s.example, para(s.lesson) + para(s.scores) +
          code('node bin/agent-engineering-suite.mjs release examples/release-evidence/fundlix-1.4.4.json') +
          '<p class="actions">' + link(repository + '/releases/tag/v1.4.4', s.receipt) +
          link(suiteRepository + '/blob/main/examples/release-evidence/fundlix-1.4.4.json', s.caseLink) +
          '</p>', 'release-example') +
        section(s.choose, cols(modules, true) + '<p class="actions">' +
          link(suiteRepository, s.github, 'button primary') +
          link(tech(lang, 'agent-engineering-suite'), s.explain, 'button') +
          '</p>',
          'module-guide'
        ) +
        section(s.roadmap, para(s.next) + '<p class="actions">' +
          link(suiteRepository + '/tree/main/examples/contribution-availability', s.claims) +
          link(suiteRepository + '/tree/main/examples/review-wait', s.wait) + '</p><p class="actions">' +
          link(suiteRepository + '/issues/3', s.board, 'button primary') +
          link(suiteRepository + '/issues?q=is%3Aissue%20is%3Aopen%20label%3A%22good%20first%20issue%22', s.starter, 'button') +
          '</p>', 'suite-roadmap') +
        section(
          isZh ? '想试本地安装？' : 'Prefer a local install?',
          para(s.distribution) +
            '<p class="actions">' + link(suiteRepository + '/blob/main/docs/installation.md', s.install) +
            link(suiteRepository + '/blob/main/docs/npm-preview.md', s.preview) + '</p>',
          'local-package'
        ) +
        section(
          c.evaluation.companionTitle,
          para(c.evaluation.companion) +
            '<p class="actions">' +
            link(inner(7), 'Fundlix Data') +
            link(inner(2), c.evaluation.product) +
            link(inner(5), s.eval) +
            '</p>',
          'companions'
        )
    ];
  }

  return [
    intro(c, i),
    section(
      c.readingTitle,
      cols(
        c.read.map(([title, detail], j) =>
          card(
            title,
            detail,
            '<p>' + link(tech(lang, chapters[j]), c.readingLink) + '</p>',
            tag(isZh ? '工程文章' : 'Engineering article')
          )
        )
      ) +
        '<p class="actions">' +
        link(tech(lang), c.techSite + ' →', 'button') +
        '</p>'
    )
  ];
}

function metadata(lang, i) {
  const c = copy[lang];
  const [title, description] = c.headings[i];
  const canonicalUrl = url(lang, i);
  const image = canonical + 'assets/xiaoling.png';
  const label = 'Fundlix · ' + c.labels[i] + ' — ' + title;
  const property = (p, value) => '<meta property="' + p + '" content="' + esc(value) + '">';
  const named = (p, value) => '<meta name="' + p + '" content="' + esc(value) + '">';
  const schema = {
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    url: canonicalUrl,
    name: label,
    description,
    inLanguage: c.language,
    isPartOf: { '@type': 'WebSite', url: canonical, name: 'Fundlix' }
  };
  return [
    '<title>' + text(label) + '</title>',
    named('description', description),
    '<link rel="canonical" href="' + esc(canonicalUrl) + '">',
    ...(i === 0 ? ['<link rel="alternate" type="text/plain" href="' + esc(canonicalUrl + overviewName) + '">'] : []),
    ...['en', 'zh', 'x-default'].map(
      (l) =>
        '<link rel="alternate" hreflang="' +
        (l === 'x-default' ? l : localeCode(l)) +
        '" href="' +
        esc(url(l === 'x-default' ? 'en' : l, i)) +
        '">'
    ),
    property('og:type', 'website'),
    property('og:site_name', 'Fundlix'),
    property('og:title', label),
    property('og:description', description),
    property('og:url', canonicalUrl),
    property('og:locale', lang === 'zh' ? 'zh_CN' : 'en_US'),
    property('og:locale:alternate', lang === 'zh' ? 'en_US' : 'zh_CN'),
    property('og:image', image),
    property('og:image:width', 1254),
    property('og:image:height', 1254),
    property('og:image:type', 'image/png'),
    property('og:image:alt', c.mascot),
    named('twitter:card', 'summary_large_image'),
    named('twitter:title', label),
    named('twitter:description', description),
    named('twitter:image', image),
    named('twitter:image:alt', c.mascot),
    '<script type="application/ld+json">' +
      JSON.stringify(schema).replace(/</g, '\\u003c') +
      '</script>'
  ].join('\n');
}

function render(lang, i) {
  const c = copy[lang];
  const other = lang === 'zh' ? 'en' : 'zh';
  const p = parentPrefix(lang, i);
  const menu = navOrder
    .map(
      (j) =>
        '<a href="' +
        esc(local(lang, i, lang, j)) +
        '"' +
        (i === j ? ' aria-current="page"' : '') +
        '>' +
        text(c.labels[j]) +
        '</a>'
    )
    .join('');
  const [hero, main] = pageContent(lang, i);
  return [
    '<!doctype html>',
    '<html lang="' + esc(c.language) + '"><head>',
    '<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
    metadata(lang, i),
    '<link rel="icon" type="image/png" href="' + p + 'assets/xiaoling.png">',
    '<link rel="stylesheet" href="' + p + 'docs.css">',
    '</head><body><a class="skip" href="#content">' + text(c.skip) + '</a>',
    '<header class="top"><div class="shell head"><a class="brand" href="' +
      esc(local(lang, i, lang, 0)) +
      '"><img src="' +
      p +
      'assets/fundlix-logo.svg" alt="Fundlix" width="405" height="120"></a>',
    '<nav class="nav" aria-label="' + esc(c.nav) + '">' + menu + '</nav>',
    '<div class="utilities"><a href="' +
      esc(local(lang, i, other, i)) +
      '" lang="' +
      localeCode(other) +
      '" hreflang="' +
      localeCode(other) +
      '">' +
      text(c.switch) +
      '</a>' +
      link(repository, c.github) +
      '</div></div></header>',
    '<main id="content">' + hero + '<div class="shell sections">' + main + '</div></main>',
    '<footer class="foot"><div class="shell"><span>' +
      text(c.footer) +
      '</span><span>' +
      link(tech(lang), c.techSite) +
      ' · ' +
      link(repository, c.github) +
      '</span></div></footer>',
    '</body></html>',
    ''
  ].join('\n');
}

function sitemap() {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
    ...Object.keys(copy).flatMap((lang) =>
      slugs.map(
        (_, i) =>
          '  <url><loc>' +
          url(lang, i) +
          '</loc>' +
          ['en', 'zh', 'x-default']
            .map(
              (l) =>
                '<xhtml:link rel="alternate" hreflang="' +
                (l === 'x-default' ? l : localeCode(l)) +
                '" href="' +
                url(l === 'x-default' ? 'en' : l, i) +
                '"/>'
            )
            .join('') +
          '</url>'
      )
    ),
    '</urlset>',
    ''
  ].join('\n');
}

const generated = [['sitemap.xml', sitemap()]];
for (const lang of Object.keys(copy)) {
  generated.push([path(lang, 0) + overviewName, overview(lang)]);
  for (let i = 0; i < slugs.length; i++)
    generated.push([path(lang, i) + 'index.html', render(lang, i)]);
}
for (const [name, body] of generated) {
  const file = resolve(root, name);
  if (check) assert.equal(readFileSync(file, 'utf8'), body, 'Generated page drift: ' + name);
  else {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body);
  }
}
console.log(
  generated.length + (check ? ' exact generated outputs verified' : ' static outputs generated')
);

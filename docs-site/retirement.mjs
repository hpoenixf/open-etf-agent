import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const base = '747220e9a8a5171ab86480f6ece90a55a1ce7eb8';
const cli = 'src/finance/planning/retirement-gap-cli.mts';
const root = new URL('../', import.meta.url);
const hash = (input) => createHash('sha256').update(input).digest('hex');
const run = (args) =>
  execFileSync(process.execPath, [fileURLToPath(new URL(cli, root)), '--example', ...args], {
    encoding: 'utf8',
    env: {}
  });
const reference = JSON.parse(
  readFileSync(new URL('fixtures/wealth-life/reference-cases.v1.json', root), 'utf8')
);
const household = reference.households.find((h) => h.id === 'pension-bridge');
export function checkedRetirement(input, normal, paused) {
  assert.equal(
    hash(JSON.stringify(input)),
    '8e21bec612e4811e7a5e085b3f4bcd112639589d6716b6d1b16f3d0df766bba9',
    'Review the pension-bridge inputs'
  );
  // Pin the complete period schedules as well as the displayed totals.
  assert.equal(
    hash(normal),
    '74e3e2adbbc2851770a14ea1b45b1e712f4bd5bf47893b1c72fd7f5417d7ab1e',
    'Review the continuous savings example'
  );
  assert.equal(
    hash(paused),
    '1f1ebf2ea4f13d261c2b80427841df62cbda455b88d54698d70e8c8adea11e0e',
    'Review the pause example'
  );
  const a = JSON.parse(normal),
    b = JSON.parse(paused);
  return { a, b, difference: Number(b.gapCents) - Number(a.gapCents) };
}
let example;
export function retirementExample(lang, peer) {
  example ??= checkedRetirement(
    [reference.assumptions, household],
    run([]),
    run(['--pause-first-year'])
  );
  const { a, b, difference } = example;
  const zh = lang === 'zh';
  const label = (cn, en) => (zh ? cn : en);
  const money = (cents) =>
    label('', 'CNY ') + (Number(cents) / 100).toLocaleString('en-US') + label(' 元', '');
  const peerLink = (id) =>
    '<a lang="' +
    label('en', 'zh-CN') +
    '" href="' +
    peer +
    '#' +
    id +
    '">' +
    label('English', '简体中文') +
    '</a>';
  const option = (result, route, title) =>
    '<div id="' +
    route +
    '" tabindex="-1"><a href="#' +
    route +
    '">' +
    title +
    '</a>' +
    '<strong>' +
    label('缺口 ', 'Shortfall ') +
    money(result.gapCents) +
    '</strong><span>' +
    label(
      '存 ' + result.paidSavingMonths + ' 个月，积累 ',
      'Saved for ' + result.paidSavingMonths + ' months · '
    ) +
    money(result.projectedPrincipalCents) +
    '</span>' +
    peerLink(route) +
    '</div>';
  const rows = b.pausedMonths
    .map(
      (month) =>
        '<tr><th scope="row">' +
        month +
        '</th><td>' +
        money(a.contributionCents) +
        '</td><td>' +
        money(0) +
        '</td></tr>'
    )
    .join('');
  return (
    '<section id="retirement" class="section"><div class="eyebrow">' +
    label('合成家庭 · 不用登录', 'Synthetic household · No sign-in') +
    '</div>' +
    '<h2>' +
    label('第一年停存，退休时还差多少？', 'What if you pause saving for a year?') +
    '</h2>' +
    '<p>' +
    label('退休目标为 ', 'The retirement target is ') +
    money(a.requiredPrincipalCents) +
    label('。选择方案查看缺口。', '. Select a plan to highlight its shortfall.') +
    '</p>' +
    '<div class="saving-choices">' +
    option(
      a,
      'saving-steady',
      label(
        '每月存 ' + money(a.contributionCents),
        'Save ' + money(a.contributionCents) + ' each month'
      )
    ) +
    option(b, 'saving-pause', label('第一年停存', 'Pause for the first year')) +
    '</div>' +
    '<p><a class="button" href="#saving-months">' +
    label(
      '缺口多了 ' + money(difference) + '，逐月核对',
      'Check the extra ' + money(difference) + ' month by month'
    ) +
    '</a></p>' +
    '<div id="saving-months" tabindex="-1"><h3>' +
    label(
      '少存了 12 笔，共 ' + money(difference) + '。生活费另有来源。',
      '12 missed deposits total ' + money(difference) + '. Living costs are funded separately.'
    ) +
    '</h3>' +
    '<p>' +
    label(
      '前 12 个月每月少存 ' +
        money(a.contributionCents) +
        '，第 13 个月起恢复原额。差额只算少存的钱。',
      'Each of the first 12 deposits falls by ' +
        money(a.contributionCents) +
        '. Normal saving resumes in month 13. Only missed deposits enter the difference.'
    ) +
    '</p>' +
    '<p>' +
    label(
      '50 岁时养老本金为 ' +
        money(a.availableRetirementPrincipalCents) +
        '。60 岁停工，月支出 8,000 元，65 岁起每月领 3,000 元，算到 70 岁前。收益和通胀均为零。',
      'At 50, ' +
        money(a.availableRetirementPrincipalCents) +
        ' is available for retirement. Spending is CNY 8,000 a month from 60 until 70. Pension income starts at 65 at CNY 3,000 a month. Return and inflation are zero.'
    ) +
    '</p>' +
    '<table class="filing-table"><caption>' +
    label('每月末存入金额', 'Month-end deposits') +
    '</caption><thead><tr><th scope="col">' +
    label('月份', 'Month') +
    '</th><th scope="col">' +
    label('继续存', 'Steady') +
    '</th><th scope="col">' +
    label('停存', 'Pause') +
    '</th></tr></thead><tbody>' +
    rows +
    '</tbody></table>' +
    '<p><a href="#saving-steady">' +
    label('回到原方案', 'Back to steady saving') +
    '</a> · ' +
    peerLink('saving-months') +
    '</p>' +
    '<details><summary>' +
    label('查看版本与复算命令', 'Source and reproduction commands') +
    '</summary><a href="https://github.com/hpoenixf/fundlix/tree/' +
    base +
    '">Fundlix v1.5.1 · ' +
    base.slice(0, 7) +
    '</a><pre><code>node ' +
    cli +
    ' --example\nnode ' +
    cli +
    ' --example --pause-first-year</code></pre></details></div></section>'
  );
}

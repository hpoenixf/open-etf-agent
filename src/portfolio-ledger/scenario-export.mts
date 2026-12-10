import type { ScenarioReport } from './scenarios.mts';
import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { ensureSafeDirectory, publishImmutable, safeDirectory } from '../storage-files.mjs';

const escape = (value: unknown) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!
  );
const money = (cents: number | null) =>
  cents == null
    ? '不可算'
    : (cents / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pct = (bps: number | null) =>
  bps == null ? '不可算' : (bps / 100).toLocaleString('zh-CN', { maximumFractionDigits: 4 }) + '%';
const reasonNames: Record<string, string> = {
  UNMAPPED_FUND: '基金缺少穿透资料',
  UNDISCLOSED_COMPOSITION: '基金内未披露部分',
  MISSING_RISK_MAPPING: '缺少资产类别或币种映射',
  MISSING_MODIFIED_DURATION: '缺少修正久期',
  UNSUPPORTED_ASSET_CLASS: '该资产类别未建模',
  DURATION_APPROXIMATION_OUT_OF_RANGE: '久期近似导致价格低于零，拒绝计算'
};
const stateNames: Record<string, string> = {
  complete: '全部可算',
  partial: '部分可算',
  'not-calculable': '不可算'
};
const rowHtml = (cells: unknown[]) =>
  '<tr>' + cells.map((cell) => '<td>' + escape(cell) + '</td>').join('') + '</tr>';
function table(headings: string[], rows: unknown[][]) {
  return (
    '<div class="table"><table><thead><tr>' +
    headings.map((label) => '<th>' + escape(label) + '</th>').join('') +
    '</tr></thead><tbody>' +
    rows.map(rowHtml).join('') +
    '</tbody></table></div>'
  );
}
function requireReport(report: ScenarioReport) {
  if (report?.schemaVersion !== 'portfolio-scenario-report@1' || !Array.isArray(report.comparisons))
    throw new Error('INVALID_PORTFOLIO_REPORT');
}

export function renderPortfolioScenarioHtml(report: ScenarioReport) {
  requireReport(report);
  const summary = table(
    ['情景', '状态', '可算覆盖', '已知贡献（元）', '占全组合', '全组合影响（元）'],
    report.comparisons.map((row) => [
      row.name,
      stateNames[row.status],
      pct(row.coverage.calculatedBps),
      money(row.knownImpactCents),
      pct(row.knownContributionBps),
      money(row.portfolioImpactCents)
    ])
  );
  const sections = report.comparisons
    .map((row) => {
      const assumptions = row.assumptions;
      const fx =
        Object.entries(assumptions.fxBps)
          .map(([currency, bps]) => currency + ' ' + pct(bps))
          .join('；') || '全部币种不变';
      const contributors = table(
        [
          '资产 / 来源基金',
          '期初金额（元）',
          '组合权重',
          '本地价格贡献',
          '汇率贡献',
          '交叉项 / 舍入',
          '总贡献（元）',
          '口径来源'
        ],
        row.contributions.map((item) => [
          item.label + ' / ' + item.fundCodes.join(', '),
          money(item.valueCents),
          pct(item.weightBps),
          money(item.localImpactCents),
          money(item.fxImpactCents),
          money(item.interactionAndRoundingCents),
          money(item.impactCents),
          item.source +
            ' · ' +
            item.factorsAsOf +
            (item.assetClass === 'bond'
              ? ' · 修正久期 ' + (item.modifiedDurationYears ?? '缺失') + ' 年'
              : '')
        ])
      );
      const missing = row.uncovered.length
        ? table(
            ['未覆盖资产 / 来源基金', '组合权重', '金额（元）', '原因'],
            row.uncovered.map((item) => [
              item.label ?? item.holdings?.map((h) => h.fundCode).join(', ') ?? item.assetId,
              pct(item.weightBps),
              money(item.valueCents),
              reasonNames[item.reason] ?? item.reason
            ])
          )
        : '<p>本情景在声明口径内全部可算。</p>';
      return (
        '<section id="scenario-' +
        escape(row.id) +
        '"><h2>' +
        escape(row.name) +
        '</h2><p class="assumption">权益 ' +
        escape(pct(assumptions.equityBps)) +
        ' · 黄金 ' +
        escape(pct(assumptions.goldBps)) +
        ' · 收益率平移 ' +
        escape(assumptions.rateBps) +
        ' bp · 汇率 ' +
        escape(fx) +
        '</p>' +
        (assumptions.note ? '<p>' + escape(assumptions.note) + '</p>' : '') +
        '<p>情景后全组合金额：<strong>' +
        money(row.postScenarioTotalCents) +
        '</strong> 元；未覆盖 ' +
        escape(pct(row.coverage.notCalculatedBps)) +
        '。部分覆盖时，“已知贡献”不能当作组合全部损益。</p><h3>主要贡献来源</h3>' +
        contributors +
        '<h3>未覆盖仓位</h3>' +
        missing +
        '</section>'
      );
    })
    .join('');
  return (
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'\">" +
    '<title>持仓情景分析</title><style>body{font:18px/1.85 system-ui,"Microsoft YaHei",sans-serif;color:#17332d;background:#f3f6f4;margin:0}main{max-width:1400px;margin:auto;padding:40px 24px}h1{font-size:34px}h2{font-size:26px}h3{font-size:20px}p{margin:18px 0}section{background:white;border:1px solid #dce5df;border-radius:16px;padding:28px;margin:28px 0}.table{overflow:auto}table{border-collapse:collapse;width:100%;font-size:16px}th,td{text-align:left;vertical-align:top;padding:14px;border-bottom:1px solid #dce5df}th{background:#eef5ef;white-space:nowrap}.muted{color:#4e655d}.assumption{background:#eef5ef;padding:14px;border-radius:8px}code{overflow-wrap:anywhere;font-size:14px}@media print{body{background:white}main{padding:0}section{break-inside:avoid}.table{overflow:visible}table{font-size:12px}th,td{padding:8px}}</style></head><body><main>' +
    '<p class="muted">只读情景估计 · CNY · 无模型或行情调用</p><h1>持仓情景分析</h1>' +
    '<p>持仓日期 ' +
    escape(report.holdingsAsOf) +
    '；声明金额 <strong>' +
    money(report.totalValueCents) +
    '</strong> 元。净值日期 ' +
    escape(report.valuation.earliestNavDate) +
    ' 至 ' +
    escape(report.valuation.latestNavDate) +
    '；穿透资料期末 ' +
    escape(report.lookThrough.compositionDates.earliest ?? '缺失') +
    ' 至 ' +
    escape(report.lookThrough.compositionDates.latest ?? '缺失') +
    '。</p>' +
    summary +
    '<nav aria-label="情景章节">' +
    report.comparisons
      .map((row) => '<a href="#scenario-' + escape(row.id) + '">' + escape(row.name) + '</a>')
      .join(' · ') +
    '</nav>' +
    sections +
    '<section><h2>计算口径</h2><p>权益、黄金采用用户声明的本地价格冲击；没有估计 beta。债券价格变化近似为 −修正久期 × 收益率变动；不含凸性、票息、信用利差、违约或期权因素。利率输入的 100 bp 表示收益率上升 1 个百分点。</p>' +
    '<p>外币资产的人民币回报 = (1 + 本地价格回报) × (1 + 汇率回报) − 1。汇率为外币相对人民币的价值变化，正值代表外币升值；未输入的币种明确按不变情景处理。现金不计利息，本币价格不变。</p>' +
    '<p>所有贡献以声明的全组合金额为分母；缺少穿透、资产映射或必要久期的部分保留“不可算”，不归一化、不猜值、不按零损益补齐。部分可算时，全组合损益与期末金额保留未知。金额按分舍入，交叉项包含舍入残差。</p>' +
    '<p>该结果为静态假设，不是价格预测。未计再平衡、交易、税费、未来现金流；不会改写持仓账本或创建交易。资料日期仅说明输入口径，不代表实时行情。</p>' +
    '<h3>输入校验值</h3>' +
    Object.entries(report.inputHashes)
      .map(([key, value]) => '<p>' + escape(key) + ': <code>' + escape(value) + '</code></p>')
      .join('') +
    '</section></main></body></html>'
  );
}

function csvCell(value: unknown) {
  let content = String(value ?? '');
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(content)) content = "'" + content;
  return '"' + content.replaceAll('"', '""') + '"';
}
export function renderPortfolioScenarioCsv(report: ScenarioReport) {
  requireReport(report);
  const rows: unknown[][] = [
    [
      'recordType',
      'scenarioId',
      'scenarioName',
      'status',
      'holdingsAsOf',
      'currency',
      'portfolioValueCents',
      'assetId',
      'sourceFundCodes',
      'weightBps',
      'valueCents',
      'impactCents',
      'contributionBps',
      'reasonOrBasis'
    ]
  ];
  for (const row of report.comparisons) {
    const prefix = [
      row.id,
      row.name,
      row.status,
      report.holdingsAsOf,
      report.currency,
      report.totalValueCents
    ];
    rows.push([
      'summary',
      ...prefix,
      '',
      '',
      row.coverage.calculatedBps,
      row.coverage.calculatedValueCents,
      row.knownImpactCents,
      row.knownContributionBps,
      'Known slice only; full portfolio impact is unknown unless status=complete'
    ]);
    for (const item of row.contributions)
      rows.push([
        'contribution',
        ...prefix,
        item.assetId,
        item.fundCodes.join('|'),
        item.weightBps,
        item.valueCents,
        item.impactCents,
        item.contributionBps,
        item.source + ' / ' + item.factorsAsOf
      ]);
    for (const item of row.uncovered)
      rows.push([
        'not-calculable',
        ...prefix,
        item.assetId ?? '',
        item.fundCodes?.join('|') ?? item.holdings?.map((h) => h.fundCode).join('|') ?? '',
        item.weightBps,
        item.valueCents,
        '',
        '',
        item.reason
      ]);
    rows.push(['assumptions', ...prefix, '', '', '', '', '', '', JSON.stringify(row.assumptions)]);
  }
  rows.push([
    'methodology',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    JSON.stringify(report.methodology)
  ]);
  return '\ufeff' + rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export async function exportPortfolioScenarios({
  directory,
  report
}: {
  directory: string;
  report: ScenarioReport;
}) {
  requireReport(report);
  const path = resolve(directory);
  await ensureSafeDirectory(dirname(path));
  await mkdir(path, { mode: 0o700 }); // A fresh directory prevents overwriting an old report or source.
  await safeDirectory(path);
  const contents = {
    'report.json': JSON.stringify(report, null, 2) + '\n',
    'report.html': renderPortfolioScenarioHtml(report),
    'report.csv': renderPortfolioScenarioCsv(report)
  };
  const manifest = {
    schemaVersion: 'portfolio-scenario-export@1',
    reportSchema: report.schemaVersion,
    files: [] as { name: string; bytes: number; sha256: string }[]
  };
  for (const [name, content] of Object.entries(contents)) {
    const bytes = Buffer.from(content);
    await publishImmutable(path, name, bytes);
    manifest.files.push({
      name,
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex')
    });
  }
  await publishImmutable(
    path,
    'manifest.json',
    Buffer.from(JSON.stringify(manifest, null, 2) + '\n')
  );
  return { directory: path, ...manifest };
}

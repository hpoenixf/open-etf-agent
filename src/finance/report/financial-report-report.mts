import { mkdir, readdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { sha256 } from '../../artifacts/source.mts';
import { safeDirectory, ensureSafeDirectory } from '../../storage/files.mts';
import { sealFinancialChartEvidence, compileFinancialChart } from '../chart/core.mts';
import {
  digest,
  jsonBytes,
  fail as failEvidence,
  keys,
  validHash as hashCheck,
  validId,
  readBounded,
  readJson,
  writeImmutable,
  inspectFinancialWorkspace,
  loadFinancialDisclosure,
  validateDisclosure,
  validateFinancialEvidence
} from './financial-report-evidence.mjs';
import {
  compileFinancialDataset,
  validateFinancialPlan,
  type FinancialDisclosureSource
} from './financial-report-metrics.mts';

type Dataset = ReturnType<typeof compileFinancialDataset>;
type Metric = Dataset['metrics'][number];
type Plan = ReturnType<typeof validateFinancialPlan>;
type Receipt = ReturnType<typeof sealFinancialChartEvidence>;
type ChartSpec = Awaited<ReturnType<typeof compileFinancialChart>>;
type ChartBundle = Awaited<ReturnType<typeof compileCharts>>;
type Trace = ReturnType<typeof traceFor>;
type ChartBase = { id: string; sectionIndex: number; metricIds: string[] };
type ChartAvailable = ChartBase & {
  status: 'available';
  datasetSha256: string;
  receipt: Receipt;
  spec: ChartSpec;
};
type Chart = ChartAvailable | (ChartBase & { status: 'unavailable'; reason: string });
type LoadedDisclosure = FinancialDisclosureSource & { original: Buffer };
type Disclosures = Map<string, LoadedDisclosure>;
type SourcePin = {
  id: string;
  recordSha256: string;
  evidenceSha256: string;
  originalSha256: string;
};
type Lock = {
  schemaVersion: 'financial-report-lock@1';
  plan: Plan;
  pinnedSources: SourcePin[];
  datasetSha256: string;
};
type Citation = { disclosureId: string; originalSha256: string; page: number };
type ArtifactOptions = {
  directory: string;
  lock: Lock;
  disclosures: Disclosures;
  lockSha256: string;
};

const fail: (code: string) => never = failEvidence as (code: string) => never;
const validHash = (v: unknown): v is string => hashCheck(v);
const array = (v: unknown): v is unknown[] => Array.isArray(v);
const record = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const field = (v: unknown, key: string): unknown => (record(v) ? v[key] : undefined);
const integer = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);
function exact(v: unknown, fields: string[]): asserts v is Record<string, unknown> {
  keys(v, fields);
}
function lookup<T>(source: ReadonlyMap<string, T>, id: string, code: string): T {
  const v = source.get(id);
  if (v === undefined) fail(code);
  return v;
}

const manifestName = 'manifest.json';
const coreFiles = ['dataset.json', 'charts.json', 'trace.json', 'report.md', 'report.html'];
const MAX_BUNDLE_BYTES = 192 * 1024 * 1024,
  MAX_MEMBER_BYTES = 16 * 1024 * 1024;
const escapeHtml = (value: unknown) =>
  String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
const escapeMarkdown = (value: unknown) =>
  String(value)
    .replaceAll('\\', '\\\\')
    .replaceAll('|', '\\|')
    .replace(/[\[\]*_<>`]/g, '\\$&');
const display = (value: number | null) =>
  value === null
    ? '—'
    : Number.isInteger(value)
      ? String(value)
      : value.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
const short = (value: string) => value.slice(0, 12);
const sourceUrl = (target: Citation) =>
  `evidence/objects/${target.originalSha256}.pdf#page=${target.page}`;

export async function lockFinancialReport({
  directory,
  plan: input
}: {
  directory: string;
  plan: unknown;
}) {
  directory = await inspectFinancialWorkspace(directory);
  const plan = validateFinancialPlan(input);
  const disclosures: Disclosures = new Map();
  for (const id of plan.disclosures)
    disclosures.set(id, await loadFinancialDisclosure({ directory, id, recordSha256: undefined }));
  const dataset = compileFinancialDataset(plan, disclosures);
  const lock: Lock = {
    schemaVersion: 'financial-report-lock@1',
    plan,
    pinnedSources: plan.disclosures.map((id) => {
      const source = lookup(disclosures, id, 'FINANCIAL_DISCLOSURE_NOT_SELECTED');
      return {
        id,
        recordSha256: source.recordSha256,
        evidenceSha256: source.record.evidenceSha256,
        originalSha256: source.record.originalSha256
      };
    }),
    datasetSha256: dataset.sha256
  };
  const lockSha256 = digest(lock);
  await writeImmutable(join(directory, 'locks'), lockSha256 + '.json', jsonBytes(lock));
  return {
    schemaVersion: lock.schemaVersion,
    lockSha256,
    datasetSha256: dataset.sha256,
    metrics: dataset.metrics.length,
    unavailable: dataset.metrics.filter((metric) => metric.value === null).length,
    comparisons: dataset.comparisons.map(({ id, status, reasons }) => ({ id, status, reasons }))
  };
}

function validateLock(lock: unknown, lockSha256: unknown): Lock {
  exact(lock, ['schemaVersion', 'plan', 'pinnedSources', 'datasetSha256']);
  if (
    lock.schemaVersion !== 'financial-report-lock@1' ||
    !validHash(lockSha256) ||
    digest(lock) !== lockSha256 ||
    !validHash(lock.datasetSha256) ||
    !array(lock.pinnedSources)
  )
    fail('FINANCIAL_LOCK_CHANGED');
  const plan = validateFinancialPlan(lock.plan);
  if (lock.pinnedSources.length !== plan.disclosures.length) fail('FINANCIAL_LOCK_CHANGED');
  for (const [index, pinned] of lock.pinnedSources.entries()) {
    exact(pinned, ['id', 'recordSha256', 'evidenceSha256', 'originalSha256']);
    if (
      pinned.id !== plan.disclosures[index] ||
      ![pinned.recordSha256, pinned.evidenceSha256, pinned.originalSha256].every(validHash)
    )
      fail('FINANCIAL_LOCK_CHANGED');
  }
  return lock as unknown as Lock; // top level and every position-bound pin were verified
}

async function loadLock(directory: string, lockSha256: string) {
  directory = await inspectFinancialWorkspace(directory);
  if (!validHash(lockSha256)) fail('FINANCIAL_LOCK_ID');
  const lock = validateLock(
      await readJson(join(directory, 'locks', lockSha256 + '.json')),
      lockSha256
    ),
    disclosures: Disclosures = new Map();
  for (const pinned of lock.pinnedSources) {
    const source = await loadFinancialDisclosure({
      directory,
      id: pinned.id,
      recordSha256: pinned.recordSha256
    });
    if (
      source.record.evidenceSha256 !== pinned.evidenceSha256 ||
      source.record.originalSha256 !== pinned.originalSha256
    )
      fail('FINANCIAL_LOCK_CHANGED');
    disclosures.set(pinned.id, source);
  }
  return { lock, disclosures };
}

async function compileCharts(dataset: Dataset, lockSha256: string) {
  const metrics = new Map(dataset.metrics.map((metric) => [metric.id, metric]));
  const runId = 'financial-' + lockSha256.slice(0, 40),
    charts: Chart[] = [];
  for (const [index, section] of dataset.sections.entries()) {
    if (!section.chart) continue;
    const rows = section.metricIds.map((id) => lookup(metrics, id, 'FINANCIAL_SECTION_INVALID')),
      first = rows[0];
    const no = (reason: string): Chart => ({
      id: section.id,
      sectionIndex: index,
      status: 'unavailable',
      reason,
      metricIds: [...section.metricIds]
    });
    if (
      rows.some(
        (metric) =>
          metric.unit !== first.unit ||
          metric.basis !== first.basis ||
          metric.scope !== first.scope ||
          metric.measurementBasis !== first.measurementBasis ||
          metric.period.kind !== first.period.kind
      )
    ) {
      charts.push(no('non-comparable-series'));
      continue;
    }
    if (rows.every((metric) => metric.value === null)) {
      charts.push(no('no-evidenced-values'));
      continue;
    }
    const keys = rows.map((metric) => `${metric.company} ${metric.period.label} ${metric.label}`);
    if (new Set(keys).size !== keys.length) {
      charts.push(no('ambiguous-chart-keys'));
      continue;
    }
    const toolCallId = 'financial-chart-' + section.id;
    const originReceiptIds = rows.map(
      (metric) =>
        'typed-source:sha256:' + digest({ metric: metric.receiptId, dataset: dataset.sha256 })
    );
    // The chart owner admits eight provenance origins. One aggregate origin binds
    // the whole ordered section when a report explicitly selects more operands.
    const origins =
      originReceiptIds.length <= 8
        ? originReceiptIds
        : ['typed-source:sha256:' + digest(originReceiptIds)];
    try {
      const sealed = sealFinancialChartEvidence({
        schemaVersion: 'chart-typed-evidence@1',
        runId,
        toolCallId,
        metric: 'financial-columns',
        unit: first.unit,
        basis: 'source-checked',
        dimension: 'category',
        asOf: rows
          .map((metric) => metric.period.end)
          .sort()
          .at(-1),
        periodStart: null,
        label: section.title,
        provenance: 'document-reported',
        originReceiptIds: origins,
        rows: rows.map((metric, i) => ({ key: keys[i], value: metric.value }))
      });
      const spec = await compileFinancialChart({
        runId,
        selection: { kind: 'financial-columns', receiptIds: [sealed.receiptId] },
        readCommittedEvidence: async ({ receiptId }: { receiptId: string }) =>
          receiptId === sealed.receiptId ? { ...sealed, status: 'succeeded', toolCallId } : null
      });
      charts.push({
        id: section.id,
        sectionIndex: index,
        status: 'available',
        metricIds: [...section.metricIds],
        datasetSha256: dataset.sha256,
        receipt: sealed,
        spec
      });
    } catch (error) {
      const code = field(error, 'code');
      if (
        typeof code !== 'string' ||
        !['CHART_EVIDENCE_INVALID', 'CHART_POINT_LIMIT', 'CHART_NONCOMPARABLE'].includes(code)
      )
        throw error;
      charts.push(
        no(code === 'CHART_EVIDENCE_INVALID' ? 'unit-value-or-label-not-supported-by-chart' : code)
      );
    }
  }
  return { schemaVersion: 'financial-report-charts@1', datasetSha256: dataset.sha256, charts };
}

function chartSvg(chart: ChartAvailable) {
  const spec = chart.spec,
    values: (number | null)[] = spec.series[0].values.map((v: unknown): number | null => {
      if (v === null || typeof v === 'number') return v;
      fail('CHART_EVIDENCE_INVALID');
    });
  const width = 940,
    height = 380,
    left = 92,
    right = 25,
    top = 50,
    bottom = 110,
    plotWidth = width - left - right,
    plotHeight = height - top - bottom;
  const finite = values.filter((value) => value !== null),
    min = Math.min(0, ...finite),
    max = Math.max(0, ...finite);
  const span = max - min || 1,
    y = (value: number) => top + ((max - value) / span) * plotHeight,
    zero = y(0),
    step = plotWidth / values.length;
  const bars = values
    .map((value, index) => {
      const x = left + index * step + step * 0.22,
        barWidth = step * 0.56,
        key = spec.keys[index];
      const box =
        value === null
          ? ''
          : `<rect x="${x}" y="${Math.min(y(value), zero)}" width="${barWidth}" height="${Math.max(1, Math.abs(y(value) - zero))}" rx="3" fill="#147d92"/>`;
      const labelY = value === null ? zero - 10 : value >= 0 ? y(value) - 10 : y(value) + 20;
      const segments = key.length > 38 ? [key.slice(0, 38), key.slice(38, 76)] : [key];
      return (
        `<g>${box}<text x="${x + barWidth / 2}" y="${labelY}" text-anchor="middle" font-size="14">${escapeHtml(display(value))}</text>` +
        segments
          .map(
            (text, i) =>
              `<text x="${x + barWidth / 2}" y="${height - bottom + 30 + i * 18}" text-anchor="middle" font-size="12">${escapeHtml(text)}</text>`
          )
          .join('') +
        '</g>'
      );
    })
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(spec.title)}"><rect width="100%" height="100%" fill="#ffffff"/><g font-family="Arial,sans-serif" fill="#18303d"><text x="${left}" y="24" font-size="16">${escapeHtml(spec.unit)}</text><line x1="${left}" y1="${zero}" x2="${width - right}" y2="${zero}" stroke="#a7bac4"/>${bars}<text x="${left}" y="${height - 12}" font-size="11" fill="#586f7b">Locked dataset ${short(chart.datasetSha256)} · missing values remain blank</text></g></svg>\n`;
}

function traceFor(dataset: Dataset) {
  return {
    schemaVersion: 'financial-report-trace@1',
    datasetSha256: dataset.sha256,
    metrics: dataset.metrics.map((metric) => ({
      id: metric.id,
      receiptId: metric.receiptId,
      value: metric.value,
      unit: metric.unit,
      disclosureId: metric.disclosureId,
      originalSha256: metric.originalSha256,
      selection: metric.selection,
      evidence: metric.evidence,
      missing: metric.missing,
      adjustment: metric.adjustment ?? null
    })),
    comparisons: dataset.comparisons.map((comparison) => ({
      id: comparison.id,
      receiptId: comparison.receiptId,
      operands: [comparison.baselineMetricId, comparison.currentMetricId],
      operandReceiptIds: comparison.operandReceiptIds,
      status: comparison.status,
      reasons: comparison.reasons,
      calculation: comparison.calculation
    }))
  };
}
function citationTargets(metric: Metric) {
  const targets = [
    ...(metric.selection && metric.selection.kind !== 'missing' && metric.selection.page
      ? [
          {
            disclosureId: metric.disclosureId,
            originalSha256: metric.originalSha256,
            page: metric.selection.page
          }
        ]
      : []),
    ...metric.evidence.map(({ disclosureId, originalSha256, page }) => ({
      disclosureId,
      originalSha256,
      page
    })),
    ...(metric.selection?.kind === 'missing'
      ? metric.selection.pages.map(({ page }) => ({
          disclosureId: metric.disclosureId,
          originalSha256: metric.originalSha256,
          page
        }))
      : [])
  ];
  return [
    ...new Map(
      targets.map((target) => [`${target.originalSha256}:${target.page}`, target])
    ).values()
  ];
}
function reportMarkdown(dataset: Dataset, charts: ChartBundle, lockSha256: string) {
  const metrics = new Map(dataset.metrics.map((metric) => [metric.id, metric])),
    comparisons = new Map(dataset.comparisons.map((item) => [item.id, item]));
  const shown = new Set<string>(),
    metricRow = (metric: Metric) => {
      shown.add(metric.id);
      const citations = citationTargets(metric)
        .map((target) => `[${target.disclosureId} p. ${target.page}](${sourceUrl(target)})`)
        .join(', ');
      return `| ${escapeMarkdown(metric.company + ' ' + metric.label)} | ${escapeMarkdown(metric.period.label)} | ${display(metric.value)} | ${escapeMarkdown(metric.unit)} | ${escapeMarkdown(metric.basis)} | ${citations || 'No readable page'}; trace: ${metric.id}${metric.missing ? '; ' + escapeMarkdown(metric.missing) : ''} |\n`;
    };
  const tableHeader =
    '| Metric | Period | Value | Unit | Basis | Original evidence |\n| --- | --- | ---: | --- | --- | --- |\n';
  let body = `# ${escapeMarkdown(dataset.title)}\n\nLock: \`${lockSha256}\`  \nDataset: \`${dataset.sha256}\`\n\n`;
  body +=
    'Numbers are extracted from locked PDF pages. Units, reporting periods and accounting interpretations are explicit operator selections; they require human review. Missing values are not estimated.\n\n';
  for (const section of dataset.sections) {
    body += `## ${escapeMarkdown(section.title)}\n\n${tableHeader}`;
    for (const id of section.metricIds) {
      body += metricRow(lookup(metrics, id, 'FINANCIAL_SECTION_INVALID'));
    }
    body += '\n';
    for (const id of section.comparisonIds) {
      const comparison = lookup(comparisons, id, 'FINANCIAL_SECTION_INVALID');
      body +=
        comparison.status === 'comparable'
          ? `- ${escapeMarkdown(comparison.label)}: change ${display(comparison.difference)} ${escapeMarkdown(comparison.unit)}; growth ${comparison.growthPercent === null ? 'unavailable' : display(comparison.growthPercent) + '%'}. Operands: ${comparison.baselineMetricId}, ${comparison.currentMetricId}.\n`
          : `- ${escapeMarkdown(comparison.label)}: not comparable (${comparison.reasons.join(', ')}). No change or growth value is reported.\n`;
      if (comparison.warnings.length) body += `  ${comparison.warnings.join('; ')}.\n`;
    }
    const chart = charts.charts.find((chart) => chart.id === section.id);
    if (chart)
      body +=
        chart.status === 'available'
          ? `\n![${escapeMarkdown(section.title)}](charts/${section.id}.svg)\n\n`
          : `\nChart unavailable: ${chart.reason}.\n\n`;
  }
  const supporting = dataset.metrics.filter((metric) => !shown.has(metric.id));
  if (supporting.length)
    body += `## Supporting operands\n\n${tableHeader}${supporting.map(metricRow).join('')}\n`;
  body += '## Interpretation and computation\n\n';
  for (const metric of dataset.metrics) {
    if (metric.adjustment)
      body += `- ${metric.id}: ${escapeMarkdown(metric.adjustment.explanation)}. ${metric.adjustment.operation} with operands ${[metric.adjustment.sourceMetricId, ...metric.adjustment.adjustmentMetricIds].join(', ')}.\n`;
    else if (metric.normalization.factor !== 1)
      body += `- ${metric.id}: ${escapeMarkdown(metric.reportedUnit)} → ${escapeMarkdown(metric.unit)}; multiply original value by ${metric.normalization.factor}.\n`;
  }
  body += `\nArithmetic: ${dataset.arithmetic}. Display uses at most six fractional digits. The exact operands and results are in [dataset.json](dataset.json).\n\n`;
  body +=
    '[Per-value trace](trace.json) · [Chart specifications](charts.json) · [Locked plan](lock.json)\n';
  return body;
}
function reportHtml(dataset: Dataset, charts: ChartBundle, lockSha256: string) {
  const metrics = new Map(dataset.metrics.map((metric) => [metric.id, metric])),
    comparisons = new Map(dataset.comparisons.map((item) => [item.id, item]));
  const shown = new Set<string>();
  const metricRow = (metric: Metric) => {
    const anchor = shown.has(metric.id) ? '' : ` id="metric-${metric.id}"`;
    shown.add(metric.id);
    const citations = citationTargets(metric)
      .map(
        (target) => `<a href="${sourceUrl(target)}">${target.disclosureId} p. ${target.page}</a>`
      )
      .join(' · ');
    const raw =
      metric.reportedValue === null
        ? '—'
        : `${display(metric.reportedValue)} ${escapeHtml(metric.reportedUnit)}`;
    return `<tr${anchor}><th>${escapeHtml(metric.company)}<br>${escapeHtml(metric.label)}</th><td>${escapeHtml(metric.period.label)}<small>${metric.period.start} – ${metric.period.end}</small></td><td class="number">${display(metric.value)}<small>${escapeHtml(metric.unit)}</small></td><td>${raw}</td><td>${escapeHtml(metric.basis)}<small>${escapeHtml(metric.measurementBasis)}</small></td><td>${citations}<small>${escapeHtml(metric.missing ?? metric.id)}</small></td></tr>`;
  };
  const table = (rows: string) =>
    `<div class="table-wrap"><table><thead><tr><th>Metric</th><th>Period</th><th>Normalized</th><th>Reported</th><th>Accounting basis</th><th>Evidence</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  const sections = dataset.sections
    .map((section) => {
      const rows = section.metricIds
        .map((id) => metricRow(lookup(metrics, id, 'FINANCIAL_SECTION_INVALID')))
        .join('');
      const comparisonsHtml = section.comparisonIds
        .map((id) => {
          const comparison = lookup(comparisons, id, 'FINANCIAL_SECTION_INVALID'),
            refs = `<a href="#metric-${comparison.baselineMetricId}">${escapeHtml(comparison.baselineMetricId)}</a> → <a href="#metric-${comparison.currentMetricId}">${escapeHtml(comparison.currentMetricId)}</a>`;
          return `<li><strong>${escapeHtml(comparison.label)}</strong>: ${comparison.status === 'comparable' ? `change ${display(comparison.difference)} ${escapeHtml(comparison.unit)}; growth ${comparison.growthPercent === null ? 'unavailable' : display(comparison.growthPercent) + '%'}` : `Not comparable: ${escapeHtml(comparison.reasons.join(', '))}`}<small>${refs}${comparison.warnings.length ? ' · ' + escapeHtml(comparison.warnings.join('; ')) : ''}</small></li>`;
        })
        .join('');
      const chart = charts.charts.find((chart) => chart.id === section.id);
      return `<section id="section-${section.id}"><h2>${escapeHtml(section.title)}</h2>${table(rows)}${comparisonsHtml ? `<ul>${comparisonsHtml}</ul>` : ''}${chart ? (chart.status === 'available' ? `<figure>${chartSvg(chart)}<figcaption>Same locked dataset; section ${chart.sectionIndex + 1}. <a href="charts/${section.id}.svg">Open chart</a></figcaption></figure>` : `<p class="notice">Chart unavailable: ${escapeHtml(chart.reason)}.</p>`) : ''}</section>`;
    })
    .join('');
  const supporting = dataset.metrics.filter((metric) => !shown.has(metric.id));
  const appendix = supporting.length
    ? `<section><h2>Supporting operands</h2>${table(supporting.map(metricRow).join(''))}</section>`
    : '';
  const adjustments = dataset.metrics
    .filter(
      (metric): metric is Extract<Metric, { schemaVersion: 'financial-adjusted-metric@1' }> =>
        metric.schemaVersion === 'financial-adjusted-metric@1'
    )
    .map(
      (metric) =>
        `<li><strong>${escapeHtml(metric.label)}</strong>: ${escapeHtml(metric.adjustment.explanation)} (${escapeHtml(metric.adjustment.operation)}; operands ${[metric.adjustment.sourceMetricId, ...metric.adjustment.adjustmentMetricIds].map((id) => `<a href="#metric-${id}">${id}</a>`).join(', ')})</li>`
    )
    .join('');
  return `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'"><title>${escapeHtml(dataset.title)}</title><style>body{margin:0;background:#eef3f5;color:#18303d;font:16px/1.65 Arial,sans-serif}main{max-width:1180px;margin:40px auto;padding:40px;background:white;border-radius:16px}h1{font-size:36px;line-height:1.2}h2{margin-top:40px;font-size:25px}a{color:#096b82}code{overflow-wrap:anywhere;font-size:12px}small{display:block;color:#586f7b;font-size:12px}table{border-collapse:collapse;width:100%;font-size:14px}th,td{padding:12px;border-bottom:1px solid #d4e1e6;text-align:left;vertical-align:top}.number{text-align:right;font-variant-numeric:tabular-nums;font-weight:bold}thead{background:#edf5f7}.table-wrap{overflow:auto}figure{margin:24px 0}svg{display:block;width:100%;height:auto}figcaption,.notice{color:#586f7b;font-size:13px}.notice{padding:12px;background:#fff7e8;border-radius:6px}.meta{padding:14px 0;border-bottom:1px solid #ccdce3}li{margin:10px 0}@media(max-width:700px){main{margin:0;padding:20px;border-radius:0}h1{font-size:28px}}@media print{body{background:white}main{margin:0;padding:0}section{break-inside:avoid}}</style></head><body><main><header><p>OPEN ETF AGENT · REPRODUCIBLE FINANCIAL REPORT</p><h1>${escapeHtml(dataset.title)}</h1><p>Each value links to its locked original PDF page. Units and accounting meanings are explicit operator selections and require human review. Missing evidence stays blank.</p><div class="meta"><small>Lock</small><code>${lockSha256}</code><small>Dataset</small><code>${dataset.sha256}</code></div></header>${sections}${appendix}${adjustments ? `<section><h2>Explicit accounting adjustments</h2><ul>${adjustments}</ul></section>` : ''}<footer><h2>Audit and offline reproduction</h2><p>${escapeHtml(dataset.arithmetic)}. Display uses at most six fractional digits.</p><p><a href="dataset.json">Exact dataset</a> · <a href="trace.json">Per-value trace</a> · <a href="charts.json">Chart specifications</a> · <a href="lock.json">Locked plan</a></p><p class="notice">This report records financial evidence and calculations. Hashes prove unchanged bytes and reproducibility; they do not certify publisher authenticity or accounting interpretation.</p></footer></main></body></html>\n`;
}

async function buildArtifacts(lock: Lock, disclosures: Disclosures, lockSha256: string) {
  const dataset = compileFinancialDataset(lock.plan, disclosures);
  if (dataset.sha256 !== lock.datasetSha256) fail('FINANCIAL_RECOMPUTATION_CHANGED');
  const charts = await compileCharts(dataset, lockSha256),
    trace = traceFor(dataset);
  const files = new Map<string, Buffer>([
    ['dataset.json', jsonBytes(dataset)],
    ['charts.json', jsonBytes(charts)],
    ['trace.json', jsonBytes(trace)],
    ['report.md', Buffer.from(reportMarkdown(dataset, charts, lockSha256))],
    ['report.html', Buffer.from(reportHtml(dataset, charts, lockSha256))],
    ['lock.json', jsonBytes(lock)]
  ]);
  for (const chart of charts.charts)
    if (chart.status === 'available')
      files.set(`charts/${chart.id}.svg`, Buffer.from(chartSvg(chart)));
  for (const [id, source] of disclosures) {
    files.set(`evidence/disclosures/${id}.json`, jsonBytes(source.record));
    files.set(`evidence/objects/${source.record.evidenceSha256}.json`, jsonBytes(source.evidence));
    files.set(`evidence/objects/${source.record.originalSha256}.pdf`, source.original);
  }
  if (
    [...files.values()].some((bytes) => bytes.length > MAX_MEMBER_BYTES) ||
    [...files.values()].reduce((total, bytes) => total + bytes.length, 0) > MAX_BUNDLE_BYTES
  )
    fail('FINANCIAL_BUNDLE_LIMIT');
  return { dataset, charts, files };
}

async function writeBundle({ directory, lock, disclosures, lockSha256 }: ArtifactOptions) {
  directory = resolve(directory);
  await safeDirectory(dirname(directory));
  const { dataset, charts, files } = await buildArtifacts(lock, disclosures, lockSha256);
  // Validate the complete artifact before creating a fresh immutable bundle.
  await mkdir(directory, { mode: 0o700 });
  for (const [name, bytes] of files) {
    await ensureSafeDirectory(dirname(join(directory, name)));
    await writeImmutable(
      dirname(join(directory, name)),
      name.slice(name.lastIndexOf('/') + 1),
      bytes
    );
  }
  const payload = {
    schemaVersion: 'financial-report-bundle@1',
    lockSha256,
    datasetSha256: dataset.sha256,
    files: Object.fromEntries(
      [...files].map(([name, bytes]) => [name, { bytes: bytes.length, sha256: sha256(bytes) }])
    )
  };
  const manifest = { ...payload, checksum: digest(payload) };
  await writeImmutable(directory, manifestName, jsonBytes(manifest));
  return {
    schemaVersion: manifest.schemaVersion,
    directory,
    lockSha256,
    datasetSha256: dataset.sha256,
    manifestSha256: digest(manifest),
    files: files.size,
    charts: charts.charts.filter((chart) => chart.status === 'available').length,
    unavailableCharts: charts.charts
      .filter((chart) => chart.status !== 'available')
      .map(({ id, reason }) => ({ id, reason }))
  };
}

export async function generateFinancialReport({
  directory,
  lockSha256,
  outputDirectory
}: {
  directory: string;
  lockSha256: string;
  outputDirectory: string;
}) {
  const { lock, disclosures } = await loadLock(directory, lockSha256);
  return writeBundle({ directory: outputDirectory, lock, disclosures, lockSha256 });
}

async function allBundleFiles(directory: string, prefix = ''): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isSymbolicLink() || (!entry.isFile() && !entry.isDirectory()))
      fail('FINANCIAL_BUNDLE_UNSAFE');
    const name = prefix + entry.name;
    if (entry.isDirectory())
      files.push(...(await allBundleFiles(join(directory, entry.name), name + '/')));
    else files.push(name);
    if (files.length > 1024) fail('FINANCIAL_BUNDLE_LIMIT');
  }
  return files.sort();
}
function safeMember(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    name.length < 240 &&
    !name.startsWith('/') &&
    !name.includes('\\') &&
    name.split('/').every((part) => part && part !== '.' && part !== '..' && !/[\p{C}]/u.test(part))
  );
}

async function readBundle(directory: string) {
  directory = await safeDirectory(resolve(directory));
  const manifestBytes = await readBounded(join(directory, manifestName), 524288);
  let manifest: unknown;
  try {
    manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(manifestBytes));
  } catch {
    fail('FINANCIAL_INVALID_JSON');
  }
  if (!manifestBytes.equals(jsonBytes(manifest))) fail('FINANCIAL_BUNDLE_CHANGED');
  exact(manifest, ['schemaVersion', 'lockSha256', 'datasetSha256', 'files', 'checksum']);
  const { checksum, ...payload } = manifest;
  const manifestFiles = manifest.files;
  if (
    manifest.schemaVersion !== 'financial-report-bundle@1' ||
    checksum !== digest(payload) ||
    !validHash(manifest.lockSha256) ||
    !validHash(manifest.datasetSha256) ||
    !record(manifestFiles) ||
    Object.keys(manifestFiles).length > 1024 ||
    coreFiles.some((name) => !Object.hasOwn(manifestFiles, name)) ||
    !Object.hasOwn(manifestFiles, 'lock.json')
  )
    fail('FINANCIAL_BUNDLE_CHANGED');
  const names = Object.keys(manifestFiles).sort();
  if (!isDeepStrictEqual(await allBundleFiles(directory), [...names, manifestName].sort()))
    fail('FINANCIAL_BUNDLE_FILES_CHANGED');
  let totalBytes = 0;
  const metadata = new Map<string, { bytes: number; sha256: string }>();
  for (const name of names) {
    if (!safeMember(name) || name === manifestName) fail('FINANCIAL_BUNDLE_UNSAFE');
    const expected = manifestFiles[name];
    exact(expected, ['bytes', 'sha256']);
    if (
      !validHash(expected.sha256) ||
      !integer(expected.bytes) ||
      expected.bytes < 1 ||
      expected.bytes > MAX_MEMBER_BYTES
    )
      fail('FINANCIAL_BUNDLE_LIMIT');
    metadata.set(name, { bytes: expected.bytes, sha256: expected.sha256 });
    totalBytes += expected.bytes;
    if (totalBytes > MAX_BUNDLE_BYTES) fail('FINANCIAL_BUNDLE_LIMIT');
  }
  const bytes = new Map<string, Buffer>();
  for (const name of names) {
    const expected = lookup(metadata, name, 'FINANCIAL_BUNDLE_FILES_CHANGED');
    const data = await readBounded(join(directory, name), expected.bytes);
    if (data.length !== expected.bytes || sha256(data) !== expected.sha256)
      fail('FINANCIAL_BUNDLE_CHANGED');
    bytes.set(name, data);
  }
  const json = (name: string): unknown => {
    const raw = lookup(bytes, name, 'FINANCIAL_BUNDLE_FILES_CHANGED');
    try {
      return JSON.parse(raw.toString('utf8'));
    } catch {
      fail('FINANCIAL_INVALID_JSON');
    }
  };
  const lock = validateLock(json('lock.json'), manifest.lockSha256),
    disclosures: Disclosures = new Map();
  for (const pinned of lock.pinnedSources) {
    const record = json(`evidence/disclosures/${pinned.id}.json`);
    exact(record, ['schemaVersion', 'disclosure', 'evidenceSha256', 'originalSha256', 'origin']);
    if (
      digest(record) !== pinned.recordSha256 ||
      record.schemaVersion !== 'financial-disclosure@1' ||
      field(record.disclosure, 'id') !== pinned.id ||
      record.evidenceSha256 !== pinned.evidenceSha256 ||
      record.originalSha256 !== pinned.originalSha256
    )
      fail('FINANCIAL_DISCLOSURE_CHANGED');
    validateDisclosure(record.disclosure);
    const rawEvidence = json(`evidence/objects/${record.evidenceSha256}.json`);
    const original = bytes.get(`evidence/objects/${record.originalSha256}.pdf`);
    if (!original || digest(rawEvidence) !== record.evidenceSha256)
      fail('FINANCIAL_EVIDENCE_CHANGED');
    const evidence = validateFinancialEvidence(rawEvidence, original);
    // The trusted disclosure and evidence codecs above verified both raw records.
    disclosures.set(pinned.id, {
      recordSha256: pinned.recordSha256,
      record: record as LoadedDisclosure['record'],
      evidence: evidence as LoadedDisclosure['evidence'],
      original
    });
  }
  if (lock.datasetSha256 !== manifest.datasetSha256) fail('FINANCIAL_LOCK_CHANGED');
  return {
    manifest: {
      ...manifest,
      lockSha256: manifest.lockSha256,
      datasetSha256: manifest.datasetSha256
    },
    lock,
    disclosures,
    bytes
  };
}

export async function verifyFinancialReport({
  directory,
  expectedManifestSha256
}: {
  directory: string;
  expectedManifestSha256?: string;
}) {
  const { manifest, lock, disclosures, bytes } = await readBundle(directory);
  const manifestSha256 = digest(manifest);
  if (expectedManifestSha256 !== undefined && expectedManifestSha256 !== manifestSha256)
    fail('FINANCIAL_EXPECTED_MANIFEST_CHANGED');
  const rebuilt = await buildArtifacts(lock, disclosures, manifest.lockSha256);
  if (
    rebuilt.files.size !== bytes.size ||
    [...rebuilt.files].some(([name, value]) => !bytes.get(name)?.equals(value))
  )
    fail('FINANCIAL_RECOMPUTATION_CHANGED');
  return {
    schemaVersion: 'financial-report-verification@1',
    verified: true,
    offline: true,
    lockSha256: manifest.lockSha256,
    datasetSha256: manifest.datasetSha256,
    manifestSha256,
    files: bytes.size,
    metrics: rebuilt.dataset.metrics.length,
    comparisons: rebuilt.dataset.comparisons.length,
    networkRequests: 0,
    parserInvocations: 0
  };
}

export async function recomputeFinancialReport({
  directory,
  outputDirectory
}: {
  directory: string;
  outputDirectory: string;
}) {
  await verifyFinancialReport({ directory });
  const { manifest, lock, disclosures } = await readBundle(directory);
  return writeBundle({
    directory: outputDirectory,
    lock,
    disclosures,
    lockSha256: manifest.lockSha256
  });
}

export async function traceFinancialValue({ directory, id }: { directory: string; id: string }) {
  if (!validId(id)) fail('FINANCIAL_TRACE_ID');
  await verifyFinancialReport({ directory });
  // The preceding offline verification recomputed and byte-matched this report's trace.
  const trace = (await readJson(join(directory, 'trace.json'))) as Trace;
  const root =
    trace.metrics.find((metric) => metric.id === id) ??
    trace.comparisons.find((comparison) => comparison.id === id);
  if (!root) fail('FINANCIAL_TRACE_NOT_FOUND');
  const seen = new Set<string>(),
    metrics: Trace['metrics'] = [];
  const visit = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    const metric = trace.metrics.find((metric) => metric.id === id);
    if (!metric) fail('FINANCIAL_TRACE_NOT_FOUND');
    metrics.push(metric);
    if (metric.adjustment)
      for (const operand of [
        metric.adjustment.sourceMetricId,
        ...metric.adjustment.adjustmentMetricIds
      ])
        visit(operand);
  };
  if ('operands' in root) root.operands.forEach(visit);
  else visit(id);
  return {
    schemaVersion: 'financial-value-trace@1',
    datasetSha256: trace.datasetSha256,
    id,
    root,
    metrics
  };
}

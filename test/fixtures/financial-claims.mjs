import {readFile} from 'node:fs/promises';
import {pdf} from './native-table-pdf.mjs';
import {createHash} from 'node:crypto';
export const financialReportDefinition = JSON.parse(await readFile(new URL('../../fixtures/financial-claims/mini-report.json', import.meta.url), 'utf8'));
export function financialReportPdf() {
  const d = financialReportDefinition, xs = [180, 300, 420];
  return pdf([[740, [26, d.caption]], [722, ...d.headers.map((text, i) => [xs[i], text])],
    ...d.rows.map((row, i) => [706 - i * 16, [28, row.metric], ...row.values.map((text, j) => [xs[j], text])])]);
}
export function financialClaimsFor(originalSha256) {
  const cell = (row, column, page = 1) => `pdf:${originalSha256}:p${page}:t1:r${row}:c${column}`;
  return [
    {id: 'revenue-yoy', operation: 'yoy', metric: 'Revenue', period: '2026-Q2', current: cell(1, 3), baseline: cell(1, 1), value: '20', unit: '%'},
    {id: 'revenue-qoq', operation: 'qoq', metric: 'Revenue', period: '2026-Q2', current: cell(1, 3), baseline: cell(1, 2), value: '9.09', unit: '%'},
    {id: 'net-margin', operation: 'margin', metric: 'Net profit', denominatorMetric: 'Revenue', period: '2026-Q2', numerator: cell(2, 3), denominator: cell(1, 3), value: '20', unit: '%'},
    {id: 'revenue-millions', operation: 'convert', metric: 'Revenue', period: '2026-Q2', source: cell(1, 3), value: '120', unit: 'USD million'},
    {id: 'revenue-chart', operation: 'chart', metric: 'Revenue', unit: 'USD million', points: [
      {period: '2025-Q2', source: cell(1, 1), value: '100'}, {period: '2026-Q1', source: cell(1, 2), value: '110'}, {period: '2026-Q2', source: cell(1, 3), value: '120'}]},
    {id: 'wrong-unit', operation: 'convert', metric: 'Revenue', period: '2026-Q2', source: cell(1, 3), value: '120', unit: 'USD'},
    {id: 'wrong-quarter', operation: 'yoy', metric: 'Revenue', period: '2026-Q2', current: cell(1, 3), baseline: cell(1, 2), value: '20', unit: '%'},
    {id: 'missing-page', operation: 'convert', metric: 'Revenue', period: '2026-Q2', source: cell(1, 3, 2), value: '120', unit: 'USD million'}
  ];
}
export const fixtureSha256 = bytes => createHash('sha256').update(bytes).digest('hex');

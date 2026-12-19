import { multiPagePdf } from './native-table-pdf.mjs';
export function statement(count = 2, change = () => {}) {
  const pages = [];
  for (let j = 0; j < Math.ceil(count / 20); j++) {
    const head = [
      'Alipay Fund Holdings',
      'As of: 2026-09-30',
      'Issued: 2026-10-03',
      'Code|Fund|Class|Units|Value|Currency|NAV|NAV date'
    ];
    let subtotal = 0;
    for (let k = j * 20; k < Math.min(count, j * 20 + 20); k++) {
      const cash = k === 0 ? 1234567 : k === 1 ? 765433 : 10000;
      const name =
        k === 2 ? 'Long Synthetic Global Multi-Asset Allocation Fund With Long Name' : 'Demo Fund';
      head.push(
        [
          String(k + 1).padStart(6, '0'),
          name,
          k % 2 ? 'C' : 'A',
          (cash / 100).toFixed(2),
          (cash / 100).toLocaleString('en-US', { minimumFractionDigits: 2 }),
          'CNY',
          '1.00',
          '2026-09-30'
        ].join('|')
      );
      subtotal += cash;
    }
    head.push('Subtotal CNY ' + (subtotal / 100).toFixed(2));
    if (j === Math.ceil(count / 20) - 1)
      head.push('Total CNY ' + (20000 + (count - 2) * 100).toFixed(2));
    head.push('Page ' + (j + 1) + '/' + Math.ceil(count / 20));
    pages.push(head);
  }
  change(pages);
  return multiPagePdf(pages.map((lines) => lines.map((line, n) => [760 - 24 * n, [18, line]])));
}

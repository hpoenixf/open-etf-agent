import { z } from 'zod';
import { prepareUploadedPdfSnapshot } from '../pdf/input.mts';
import { digest, inspectPortfolioInput, isDay, type PortfolioPosition } from './model.mts';

const columns = [
  'fundCode',
  'name',
  'shareClass',
  'units',
  'value',
  'currency',
  'nav',
  'navDate'
] as const;
const field = z
  .string()
  .trim()
  .max(150)
  .refine((s) => !/[\u0000-\u001f\u007f]/.test(s));
const line = z.strictObject({
  fundCode: field,
  name: field,
  shareClass: field,
  units: field,
  value: field,
  currency: field,
  nav: field,
  navDate: field
});
const edits = z.strictObject({
  account: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/),
  rows: z
    .array(z.strictObject({ fields: line, exclude: z.boolean() }))
    .min(1)
    .max(512)
});
type Fields = z.infer<typeof line>;
type Row = { page: number; row: number; fields: Fields };
function amount(value: string) {
  if (!/^(?:0|[1-9]\d{0,9}|[1-9]\d{0,2}(?:,\d{3}){1,3})(?:\.\d{1,2})?$/.test(value)) return null;
  const [yuan, fraction = ''] = value.replaceAll(',', '').split('.');
  const cents = Number(yuan) * 100 + Number(fraction.padEnd(2, '0'));
  return cents <= 100000000000 ? cents : null;
}
const normalized = (s: string) => (s === '-' || s === '—' ? '' : s);
const split = (s: string) => s.split('|').map((v) => normalized(v.trim()));

// The PDF parser preserves text item order, not a visual table guarantee. Only
// accept a named, repeated header with unambiguous page and row boundaries.
export async function readFundPdf(bytes: Buffer) {
  const snapshot = await prepareUploadedPdfSnapshot(bytes);
  const rows: Row[] = [];
  let asOf = '',
    issuedOn = '',
    declared: number | null = null;
  const subtotals: (number | null)[] = [];
  for (const [index, text] of snapshot.pages.entries()) {
    const lines = text
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!lines.length) throw Error('SCAN');
    if (!/^(?:支付宝(?:个人)?基金持仓证明|Alipay Fund Holdings)$/i.test(lines.shift()!))
      throw Error('LAYOUT');
    const date = /^(?:持仓日期|As of)[:： ]+([0-9-]+)$/.exec(lines.shift() ?? '')?.[1];
    const issued = /^(?:开具日期|Issued)[:： ]+([0-9-]+)$/.exec(lines.shift() ?? '')?.[1];
    const footer = /^(?:Page |第)(\d+)(?:\/|页\s*共)(\d+)页?$/.exec(lines.pop() ?? '');
    if (
      !isDay(date) ||
      !isDay(issued) ||
      issued < date ||
      (index && (date !== asOf || issued !== issuedOn))
    )
      throw Error('DATE');
    if (!footer || Number(footer[1]) !== index + 1 || Number(footer[2]) !== snapshot.pages.length)
      throw Error('PAGE');
    asOf = date;
    issuedOn = issued;
    const titles = [
      'Code|Fund|Class|Units|Value|Currency|NAV|NAV date',
      '基金代码|基金名称|份额类别|持有份额|持有金额|币种|单位净值|净值日期'
    ];
    const header = lines[0]?.includes('|')
      ? split(lines.shift()!).join('|')
      : lines.splice(0, 8).join('|');
    if (!titles.includes(header)) throw Error('COLUMNS');
    if (index === snapshot.pages.length - 1 && /^(?:合计|Total)/.test(lines.at(-1) ?? '')) {
      const total = /^(?:合计|Total)[:： ]+(?:CNY|人民币)\s+([\d,.]+)$/.exec(lines.pop()!);
      if (!total || (declared = amount(total[1])) === null) throw Error('TOTAL');
    }
    let subtotal = null;
    if (/^(?:小计|Subtotal)/.test(lines.at(-1) ?? '')) {
      const value = /^(?:小计|Subtotal)[:： ]+(?:CNY|人民币)\s+([\d,.]+)$/.exec(lines.pop()!);
      if (!value || (subtotal = amount(value[1])) === null) throw Error('TOTAL');
    }
    subtotals.push(subtotal);
    let number = 0;
    while (lines.length) {
      const parts = lines[0].includes('|')
        ? split(lines.shift()!)
        : lines.splice(0, 8).map(normalized);
      if (parts.length !== 8 || parts.some((p) => p.includes('|')) || rows.length >= 512)
        throw Error('COLUMNS');
      const fields = line.parse(Object.fromEntries(columns.map((key, j) => [key, parts[j]])));
      rows.push({ page: index + 1, row: ++number, fields });
    }
    if (!number) throw Error('PAGE');
  }
  if (!rows.length) throw Error('EMPTY');
  return { source: snapshot.originalSha256, asOf, issuedOn, declared, subtotals, rows };
}
export type Statement = Awaited<ReturnType<typeof readFundPdf>>;

export function reviewFundPdf(source: Statement, raw: unknown) {
  const { account, rows } = edits.parse(raw);
  if (rows.length !== source.rows.length) throw Error('ROW_COUNT');
  const reasons = new Set<string>();
  const codes = new Set<string>(),
    positions: PortfolioPosition[] = [];
  let known = 0,
    missing = 0,
    excluded = 0;
  const sums = source.subtotals.map(() => 0);
  const partialPages = new Set<number>();
  const evidence = rows.map(({ fields: f, exclude }, i) => {
    const { page, row, fields: original } = source.rows[i];
    const changed = columns.filter((k) => original[k] !== f[k]);
    const at = page + '-' + row;
    const valueCents = amount(f.value);
    if (exclude) {
      excluded++;
      partialPages.add(page);
    } else {
      const note = (reason: string) => reasons.add(at + ' ' + reason);
      if (
        !/^\d{6}$/.test(f.fundCode) ||
        !f.name ||
        !/^([A-Z0-9]{1,8}|人民币|普通)$/.test(f.shareClass)
      )
        note('核对代码、名称与份额类别');
      if (codes.has(f.fundCode)) note('重复代码，请核对或排除重复行');
      codes.add(f.fundCode);
      if (!['CNY', '人民币'].includes(f.currency)) note('币种缺失或不支持');
      else if (f.value && valueCents === null) note('金额格式有误');
      else if (valueCents === null) {
        missing++;
        partialPages.add(page);
      } else {
        known += valueCents;
        sums[page - 1] += valueCents;
      }
      if ((f.navDate && (!isDay(f.navDate) || f.navDate > source.asOf)) || (f.nav && !f.navDate))
        note('净值日期无效');
      if (
        [f.nav, f.units].some((s) => s && !/^(0|[1-9]\d{0,11})(\.\d{1,8})?$/.test(s)) ||
        (f.nav && Number(f.nav) === 0)
      )
        note('份额或单位净值格式有误');
      positions.push({
        bucket: 'fund',
        fundCode: f.fundCode,
        units: f.units || null,
        nav: f.nav || null,
        navDate: f.navDate || null,
        valueCents
      });
    }
    return {
      page,
      row,
      originalSha256: digest(original),
      changed,
      exclude,
      ...(exclude ? {} : { fundCode: f.fundCode, name: f.name, shareClass: f.shareClass })
    };
  });
  if (!positions.length) reasons.add('没有可导入的基金');
  const difference = source.declared === null ? null : source.declared - known;
  const complete = excluded === 0 && missing === 0 && difference === 0;
  if (!excluded && !missing) {
    if (difference !== null && difference !== 0) reasons.add('总额不一致，请回到原页核对');
  }
  source.subtotals.forEach((value, index) => {
    if (
      value !== null &&
      (value < sums[index] || (!partialPages.has(index + 1) && value !== sums[index]))
    )
      reasons.add('第 ' + (index + 1) + ' 页小计不一致');
  });
  if (difference !== null && difference < 0) reasons.add('已知金额超过合计');
  const checked = reasons.size
    ? null
    : inspectPortfolioInput({
        schemaVersion: 'portfolio-import@1',
        asOf: source.asOf,
        currency: 'CNY',
        complete,
        accounts: [
          {
            accountId: account,
            complete,
            declaredTotalCents: excluded ? null : source.declared,
            positions
          }
        ]
      });
  const audit = {
    source: source.source,
    issuedOn: source.issuedOn,
    asOf: source.asOf,
    complete: !!checked && complete,
    declared: source.declared,
    difference,
    excluded,
    missing,
    evidence
  };
  return {
    audit,
    known,
    count: positions.length,
    reasons: [...reasons],
    checked,
    revision: checked
      ? digest({ audit, account, rows, input: checked.inputSha256, anomalies: checked.anomalies })
      : null
  };
}

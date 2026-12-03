// A column date alone never proves a quarter. Keep quarter, FY and YTD apart.
const monthEnds = new Map([['March', [3, 31]], ['June', [6, 30]], ['September', [9, 30]], ['December', [12, 31]]]);
export function financialPeriod(header) {
  if (typeof header !== 'string') return null;
  let m = /^(\d{4})[- ]Q([1-4])$/.exec(header);
  if (m) return `${m[1]}-Q${m[2]}`;
  m = /^Q([1-4]) (\d{4})$/.exec(header);
  if (m) return `${m[2]}-Q${m[1]}`;
  m = /^(\d{4})(?:-FY)?$/.exec(header) ?? /^FY (\d{4})$/.exec(header);
  if (m) return `${m[1]}-FY`;
  m = /^(\d{4})-(6M|9M)$/.exec(header);
  if (m) return `${m[1]}-${m[2]}`;
  m = /^(Three|Six|Nine|Twelve) months ended (\d{1,2}) (March|June|September|December) (\d{4})$/.exec(header);
  if (!m) return null;
  const [month, day] = monthEnds.get(m[3]);
  if (Number(m[2]) !== day) return null;
  if (m[1] === 'Three') return `${m[4]}-Q${month / 3}`;
  if (m[1] === 'Six' && month === 6) return `${m[4]}-6M`;
  if (m[1] === 'Nine' && month === 9) return `${m[4]}-9M`;
  if (m[1] === 'Twelve' && month === 12) return `${m[4]}-FY`;
  return null;
}
export const validFinancialPeriod = value => typeof value === 'string' && /^(19|20)\d{2}-(Q[1-4]|FY|6M|9M)$/.test(value);
export function comparisonPeriod(period, operation) {
  if (!validFinancialPeriod(period)) return null;
  const [year, part] = period.split('-');
  if (operation === 'yoy') return `${Number(year) - 1}-${part}`;
  if (operation !== 'qoq' || !part.startsWith('Q')) return null;
  const q = Number(part[1]);
  return q === 1 ? `${Number(year) - 1}-Q4` : `${year}-Q${q - 1}`;
}
export function financialUnit(label) {
  if (typeof label !== 'string') return null;
  if (label === '%') return {dimension: 'ratio', scale: 0.01, factor: {n: 1n, d: 100n}};
  if (label === 'ratio') return {dimension: 'ratio', scale: 1, factor: {n: 1n, d: 1n}};
  if (label === 'bps') return {dimension: 'ratio', scale: 0.0001, factor: {n: 1n, d: 10000n}};
  const m = /^(USD|EUR|GBP|CNY|RMB|JPY|HKD)(?: (thousand|million|billion))?$/.exec(label);
  if (!m) return null;
  const scale = {thousand: 1000, million: 1000000, billion: 1000000000}[m[2]] ?? 1;
  return {dimension: m[1] === 'RMB' ? 'CNY' : m[1], scale, factor: {n: BigInt(scale), d: 1n}};
}

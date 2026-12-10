// Deliberately narrow interchange: no delimiter guessing or positional inference.
import type { Readable } from 'node:stream';
const invalid = (): never => {
  throw new Error('INVALID_STATEMENT_CSV');
};
const limit = 128 * 1024;
function cents(text: string): number {
  const match = /^(0|[1-9]\d{0,9})(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return invalid();
  return Number(BigInt(match[1]) * 100n + BigInt((match[2] ?? '').padEnd(2, '0')));
}
export async function readCsvStatement(source: Readable, asOf: string, totalCny: string) {
  let bytes = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of source) {
    const data = Buffer.from(chunk);
    bytes += data.length;
    if (bytes > limit) invalid();
    chunks.push(data);
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  } catch {
    return invalid();
  }
  const rows = text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  if (
    rows.shift() !== 'fundCode,bucket,navDate,marketValueCny' ||
    rows.length === 0 ||
    rows.length > 512
  )
    invalid();
  const holdings = rows.map((line) => {
    const cols = line.split(',');
    if (cols.length !== 4) invalid();
    const [fundCode, bucket, navDate, value] = cols;
    return { fundCode, bucket, navDate, valueCents: cents(value) };
  });
  return {
    schemaVersion: 'fund-valuation-statement@1',
    currency: 'CNY',
    asOf,
    declaredTotalCents: cents(totalCny),
    holdings
  };
}

// Bounded exact arithmetic for independent claim checks. This module never
// interprets source authority, currencies, periods, or model-written formulas.
const power = n => 10n ** BigInt(n);
export function decimal(value) {
  if (typeof value !== 'string' || value.length > 96 || !/^[+-]?\d+(?:\.\d+)?$/.test(value)) return null;
  const scale = value.split('.')[1]?.length ?? 0;
  if (scale > 24) return null;
  return {n: BigInt(value.replace('.', '')), d: power(scale)};
}
export const add = (a, b) => ({n: a.n * b.d + b.n * a.d, d: a.d * b.d});
export const subtract = (a, b) => ({n: a.n * b.d - b.n * a.d, d: a.d * b.d});
export const multiply = (a, b) => ({n: a.n * b.n, d: a.d * b.d});
export function divide(a, b) {
  if (b.n === 0n) return null;
  const negative = b.n < 0n;
  return {n: a.n * b.d * (negative ? -1n : 1n), d: a.d * b.n * (negative ? -1n : 1n)};
}
export const equal = (a, b) => a.n * b.d === b.n * a.d;
export function rounded(value, places) {
  const magnitude = value.n < 0n ? -value.n : value.n;
  const scaled = magnitude * power(places);
  const units = scaled / value.d + (2n * (scaled % value.d) >= value.d ? 1n : 0n);
  const digits = units.toString().padStart(places + 1, '0');
  return (value.n < 0n && units !== 0n ? '-' : '') + (places ? digits.slice(0, -places) + '.' + digits.slice(-places) : digits);
}
export function sourceDecimal(text) {
  if (typeof text !== 'string') return null;
  return decimal(text.replaceAll(',', '').replace(/^\((.*)\)$/, '-$1'));
}
export const hundred = Object.freeze({n: 100n, d: 1n});

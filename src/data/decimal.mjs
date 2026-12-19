// Bridge observations have at most 32 decimal places. Keep the original
// strings for display, using a common scale for subtraction and plotting.
export function scaled(value) {
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole + fraction.padEnd(32, '0'));
}
export function difference(last, first) {
  const delta = scaled(last) - scaled(first);
  const digits = String(delta < 0n ? -delta : delta).padStart(33, '0');
  const fraction = digits.slice(-32).replace(/0+$/, '');
  return (delta < 0n ? '-' : '') + digits.slice(0, -32) + (fraction ? '.' + fraction : '');
}

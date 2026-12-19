export function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function exact(input: unknown, names: string[]) {
  if (
    !object(input) ||
    Object.keys(input).length !== names.length ||
    !names.every((name) => Object.hasOwn(input, name))
  )
    throw new Error('FUND_DATA_INVALID_CONTRACT');
  return input;
}

export function parseInput(bytes: Uint8Array): unknown {
  if (bytes.byteLength > 131072) throw new Error('FUND_DATA_INPUT_TOO_LARGE');
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
}

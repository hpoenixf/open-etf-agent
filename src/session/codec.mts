import { createHash } from 'node:crypto';
const MAX_JSON = 3 * 1048576;
// Checkpoints may repeat report, proposal, answer and outcome bodies.
export const MAX_CHECKPOINT_JSON = 12 * 1048576;
export function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
export const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
export const identifier = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,199}$/.test(value) &&
  !value.includes('://');
export const digest = (value: string) => createHash('sha256').update(value).digest('hex');
export const hash = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const canonical = (value: unknown) =>
  JSON.stringify(value, function (_key, item) {
    return object(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((name) => [name, item[name]])
        )
      : item;
  });
export function fields(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
  code = 'INVALID_DEFINITION'
): void {
  if (
    !object(value) ||
    required.some((key) => !Object.hasOwn(value, key)) ||
    Object.keys(value).some((key) => !required.includes(key) && !optional.includes(key))
  )
    fail(code);
}
export function json(value: unknown, maximum = MAX_JSON) {
  let nodes = 0;
  function check(item: unknown, depth: number) {
    if (++nodes > 100000 || depth > 64) fail('JSON_BOUND');
    if (item === null || typeof item === 'boolean') return;
    if (typeof item === 'string') {
      if (Buffer.byteLength(item) > maximum) fail('JSON_BOUND');
      return;
    }
    if (typeof item === 'number') {
      if (!Number.isFinite(item)) fail('INVALID_JSON');
      return;
    }
    if (!object(item) && !Array.isArray(item)) fail('INVALID_JSON');
    if (
      Object.getPrototypeOf(item) !== Object.prototype &&
      Object.getPrototypeOf(item) !== Array.prototype &&
      Object.getPrototypeOf(item) !== null
    )
      fail('INVALID_JSON');
    for (const key of Object.keys(item)) {
      if (['__proto__', 'prototype', 'constructor'].includes(key)) fail('INVALID_JSON');
      check((item as Record<string, unknown>)[key], depth + 1);
    }
    if (Array.isArray(item) && Object.keys(item).length !== item.length) fail('INVALID_JSON');
  }
  check(value, 0);
  const text = JSON.stringify(value);
  if (Buffer.byteLength(text) > maximum) fail('JSON_BOUND');
  return text;
}
export function parsed<T = unknown>(text: string, maximum = MAX_JSON): T {
  if (typeof text !== 'string' || Buffer.byteLength(text) > maximum) fail('JSON_BOUND');
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    fail('INVALID_JSON');
  }
  json(value, maximum);
  return value as T;
}

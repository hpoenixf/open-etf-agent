import { readProjectJson } from '../research-project/project-json.mts';

export async function readSuiteJson(path: string, bytes: number): Promise<unknown> {
  return readProjectJson(path, bytes);
}

export function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function errorCode(value: unknown): string | undefined {
  if (value instanceof Error && 'code' in value && typeof value.code === 'string') {
    return value.code;
  }
}

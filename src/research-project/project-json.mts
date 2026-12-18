import type { Fields } from './contracts.mts';
import { open, constants } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { safeDirectory } from '../storage/files.mts';

function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
export async function readProjectJson<T = Fields>(path: string, limit = 2097152): Promise<T> {
  await safeDirectory(dirname(resolve(path)));
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > limit) fail('PROJECT_UNSAFE_FILE');
    const buffer = Buffer.alloc(limit + 1);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await file.read(buffer, size, buffer.length - size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    const bytes = buffer.subarray(0, size);
    if (bytes.length > limit) fail('PROJECT_UNSAFE_FILE');
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } finally {
    await file.close();
  }
}

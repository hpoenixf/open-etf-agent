import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';

export function resolveStorageDirectory(input: string): string {
  const path = resolve(input);
  if (process.platform !== 'darwin' || !(path === '/var' || path.startsWith('/var/'))) {
    return path;
  }
  // Recognize only the OS alias. The caller still verifies the entire remaining
  // path against its real path and rejects symlinks below this prefix.
  try {
    return realpathSync('/var') === '/private/var' ? '/private' + path : path;
  } catch {
    return path;
  }
}

import { lstatSync, realpathSync } from 'node:fs';
import { resolveStorageDirectory } from '../storage/path.mts';
import { fail } from './codec.mts';

// Shared artifact-directory validation; it has no database dependency.
export function safeExistingDirectory(directory: string) {
  const path = resolveStorageDirectory(directory);
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync(path) !== path)
    fail('UNSAFE_SESSION_DIRECTORY');
  return path;
}

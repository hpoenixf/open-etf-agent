import { lstat, realpath, open, link, unlink, mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { resolveStorageDirectory } from '../storage-path.mts';
import type { FileHandle } from 'node:fs/promises';
type Operation =
  | { syscall: 'link'; path: string; dest: string }
  | { syscall: 'mkdir'; path: string; dest?: never };
type FileError = NodeJS.ErrnoException & { dest?: unknown };
const fail = (message: string): never => {
  throw new Error(message);
};
// Only called after this module's own mkdir/link operation failed. Lost-code
// fallback accepts the exact native message for that operation and its paths,
// never an arbitrary message containing an errno. Caller still verifies state.
function existingAt(error: unknown, { syscall, path, dest }: Operation): boolean {
  const expected =
    syscall === 'link'
      ? `EEXIST: file already exists, link '${path}' -> '${dest}'`
      : `EEXIST: file already exists, mkdir '${path}'`;
  const seen = new Set<object>();
  for (let depth = 0; error && typeof error === 'object' && depth < 8; depth++) {
    const native = error as FileError;
    if (seen.has(error) || ['AbortError', 'TimeoutError'].includes(native.name)) return false;
    seen.add(error);
    if (native.code !== undefined) {
      return (
        native.code === 'EEXIST' &&
        (native.syscall === undefined || native.syscall === syscall) &&
        (native.path === undefined || native.path === path) &&
        (native.dest === undefined || native.dest === dest)
      );
    }
    if (native.message === expected) return true;
    error = native.cause;
  }
  return false;
}
export async function safeDirectory(directory: string): Promise<string> {
  const path = resolveStorageDirectory(directory);
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (await realpath(path)) !== path)
    fail('Unsafe directory or symlink');
  return path;
}
export async function ensureSafeDirectory(directory: string): Promise<string> {
  const path = resolveStorageDirectory(directory);
  try {
    return await safeDirectory(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  // Verify every existing ancestor before making the first missing component.
  await ensureSafeDirectory(dirname(path));
  try {
    await mkdir(path, { mode: 0o700 });
  } catch (error) {
    if (!existingAt(error, { syscall: 'mkdir', path })) throw error;
  }
  return safeDirectory(path);
}
const checkSignal = (signal?: AbortSignal) => signal?.throwIfAborted();

// Link publishes a fully written temporary inode without overwriting a target.
// This is not a multi-file transaction: partial paths are explicit on failure.
export async function publishImmutable(
  directory: string,
  filename: string,
  bytes: string | Uint8Array,
  signal?: AbortSignal
): Promise<void> {
  directory = await safeDirectory(directory);
  checkSignal(signal);
  const temp = join(directory, '.' + filename + '-' + randomUUID());
  const destination = join(directory, filename);
  let handle: FileHandle | null | undefined;
  try {
    handle = await open(temp, 'wx', 0o600);
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    handle = null;
    checkSignal(signal);
    await safeDirectory(directory);
    // Directory validation yields: observe cancellation again before dispatch.
    checkSignal(signal);
    try {
      await link(temp, destination);
    } catch (error) {
      checkSignal(signal);
      if (!existingAt(error, { syscall: 'link', path: temp, dest: destination })) {
        if ((error as NodeJS.ErrnoException | null)?.code === 'EEXIST')
          throw Object.assign(new Error('Filesystem error identity mismatch', { cause: error }), {
            code: 'FILESYSTEM_ERROR_IDENTITY_MISMATCH'
          });
        throw error;
      }
      if ((error as NodeJS.ErrnoException | null)?.code === 'EEXIST') throw error;
      throw Object.assign(
        new Error('EEXIST: immutable destination already exists', { cause: error }),
        { code: 'EEXIST' }
      );
    }
  } finally {
    await handle?.close().catch(() => {});
    await unlink(temp).catch(() => {});
  }
}

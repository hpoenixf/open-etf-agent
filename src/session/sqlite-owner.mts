import { DatabaseSync } from 'node:sqlite';
import { lstatSync, realpathSync, openSync, closeSync, readSync, type Stats } from 'node:fs';
import { join } from 'node:path';
import { localRows } from '../local-runtime-rows.mjs';
import { ensureSafeDirectory } from '../storage-files.mjs';
import { resolveStorageDirectory } from '../storage-path.mts';
import { prepareSessionRecovery } from './recovery.mts';
import { fail } from './codec.mts';

type LocalRows = ReturnType<typeof localRows>;
interface LocalOptions {
  directory: string;
  readOnly: boolean;
  existingOnly: boolean;
  schemas: readonly string[];
  version: number;
  isClosed: () => boolean;
  validateSchema: (db: LocalRows) => void;
}

export const APP_ID = 0x4f455446;

export function safeExistingDirectory(directory: string) {
  const path = resolveStorageDirectory(directory);
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync(path) !== path)
    fail('UNSAFE_SESSION_DIRECTORY');
  return path;
}
function safeFile(path: string, required: true): Stats;
function safeFile(path: string, required?: boolean): Stats | null;
function safeFile(path: string, required = false): Stats | null {
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) fail('UNSAFE_SESSION_FILE');
    return stat;
  } catch (error) {
    if (!required && (error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}
export async function openLocal({
  directory,
  readOnly,
  existingOnly,
  schemas,
  version,
  isClosed,
  validateSchema
}: LocalOptions) {
  directory = readOnly ? safeExistingDirectory(directory) : await ensureSafeDirectory(directory);
  const filename = join(directory, 'session.sqlite');
  const paths = ['', '-journal', '-wal', '-shm'].map((suffix) => filename + suffix);
  for (const path of paths) safeFile(path);
  if (readOnly && paths.slice(1).some((path) => safeFile(path)))
    fail('SESSION_READ_SIDECAR_UNSUPPORTED');
  let fresh = false;
  if (!safeFile(filename)) {
    if (readOnly || existingOnly) fail('SESSION_NOT_FOUND');
    if (paths.slice(1).some((path) => safeFile(path))) fail('ORPHAN_SESSION_SIDECAR');
    const handle = openSync(filename, 'wx', 0o600);
    closeSync(handle);
    fresh = true;
  } else {
    const handle = openSync(filename, 'r');
    try {
      const bytes = Buffer.alloc(16);
      if (readSync(handle, bytes, 0, 16, 0) !== 16 || bytes.toString() !== 'SQLite format 3\0')
        fail('UNSUPPORTED_SESSION_SCHEMA');
    } finally {
      closeSync(handle);
    }
  }
  let db: LocalRows | undefined,
    identity: Stats,
    recovery: ReturnType<typeof prepareSessionRecovery> | undefined;
  try {
    // An unrelated database must not undergo writable recovery before schema admission.
    if (!fresh && !readOnly) {
      try {
        const reader = new DatabaseSync(filename, { readOnly: true, timeout: 1000 });
        try {
          validateSchema(localRows(reader));
        } finally {
          reader.close();
        }
      } catch (error) {
        if ((error as { errcode?: number }).errcode !== 776) throw error;
        recovery = prepareSessionRecovery({
          filename,
          validateSchema: (connection) => validateSchema(localRows(connection))
        });
      }
    }
    recovery?.assertCurrent();
    recovery?.originalStarting();
    db = localRows(new DatabaseSync(filename, { timeout: 1000, readOnly }));
    safeExistingDirectory(directory);
    identity = safeFile(filename, true);
    if (fresh) {
      db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; BEGIN IMMEDIATE');
      try {
        for (const schema of schemas) db.exec(schema);
        db.exec(`PRAGMA application_id=${APP_ID}; PRAGMA user_version=${version}; COMMIT`);
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }
    validateSchema(db);
    if (!readOnly)
      db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=1000; PRAGMA synchronous=FULL');
    recovery?.complete();
    recovery = undefined;
  } catch (error) {
    db?.close();
    throw recovery ? recovery.failed(error) : error;
  }
  function ready() {
    if (readOnly && paths.slice(1).some((path) => safeFile(path)))
      fail('SESSION_READ_SIDECAR_UNSUPPORTED');
    if (isClosed()) fail('SESSION_CLOSED');
    safeExistingDirectory(directory);
    for (const path of paths) safeFile(path, path === filename);
    const current = safeFile(filename, true);
    if (current.ino !== identity.ino || current.dev !== identity.dev) fail('SESSION_FILE_REPLACED');
  }
  const active = db;
  function transaction<T>(operation: () => T): T {
    ready();
    active.exec(readOnly ? 'BEGIN' : 'BEGIN IMMEDIATE');
    try {
      const value = operation();
      if (value && typeof (value as { then?: unknown }).then === 'function')
        fail('ASYNC_TRANSACTION_REFUSED');
      active.exec('COMMIT');
      return value;
    } catch (error) {
      active.exec('ROLLBACK');
      throw error;
    }
  }
  return { directory, db: active, transaction };
}

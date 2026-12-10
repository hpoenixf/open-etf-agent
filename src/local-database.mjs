// SQLite is an offline development store. Check before creating even an empty
// file, including in commands without a Project record.
import { localDatabaseAllowed } from './project-persistence.mjs';

export function requireLocalDatabase(env = process.env) {
  if (!localDatabaseAllowed(env))
    throw Object.assign(new Error('PROJECT_LOCAL_DATABASE_DISABLED'), {
      code: 'PROJECT_LOCAL_DATABASE_DISABLED'
    });
}

export function openLocalDatabase(...args) {
  requireLocalDatabase();
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  return new DatabaseSync(...args);
}

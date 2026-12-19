import pg from 'pg';
import { randomBytes } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { ensureSafeDirectory, publishImmutable } from '../storage/files.mts';
import { postgresRuntimeClientOptions } from '../postgres/runtime-client.mts';
import {
  runPostgresScopeTransaction,
  type PostgresTransaction
} from '../postgres/async-transaction.mts';
import { digest } from './model.mts';
import { readPrivatePortfolioJson } from './statement.mts';

const schema = 'open_etf_local_portfolio';
const idFile = 'portfolio-store-id.json';
const errorCode = (e: unknown) => (e as NodeJS.ErrnoException | null)?.code;
export async function withPortfolioPostgres<T>(
  directory: string,
  owner: string,
  workspace: string,
  work: (tx: PostgresTransaction) => Promise<T>
) {
  const url = process.env.OPEN_ETF_AGENT_PORTFOLIO_DATABASE_URL;
  if (!url || !/^postgres(?:ql)?:\/\//.test(url)) throw new Error('PORTFOLIO_POSTGRES_REQUIRED');
  const client = new pg.Client(postgresRuntimeClientOptions(url));
  client.on('error', () => {});
  try {
    await client.connect();
    await client.query('SET search_path TO pg_catalog');
    const result = await client.query<{ safe: boolean }>(
      `
      SELECT NOT (r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication)
        AND has_schema_privilege(current_user,$1,'USAGE') AND NOT has_schema_privilege(current_user,$1,'CREATE')
        AND (SELECT count(*)=4 FROM pg_class t JOIN pg_namespace n ON n.oid=t.relnamespace
        WHERE n.nspname=$1 AND t.relname IN ('bindings','drafts','versions','audit') AND t.relkind='r'
          AND t.relrowsecurity AND t.relforcerowsecurity AND NOT pg_has_role(current_user,t.relowner,'MEMBER')
          AND has_table_privilege(current_user,t.oid,'SELECT') AND has_table_privilege(current_user,t.oid,'INSERT')
          AND NOT has_table_privilege(current_user,t.oid,'DELETE') AND NOT has_table_privilege(current_user,t.oid,'TRUNCATE')
          AND NOT has_table_privilege(current_user,t.oid,'UPDATE')
          AND (t.relname='drafts' OR NOT has_any_column_privilege(current_user,t.oid,'UPDATE'))) AS safe
      FROM pg_roles r WHERE r.rolname=current_user`,
      [schema]
    );
    if (!result.rows[0]?.safe) throw new Error('PORTFOLIO_POSTGRES_SCOPE');
    directory = await ensureSafeDirectory(directory);
    const stat = await lstat(directory);
    if (typeof process.getuid !== 'function' || stat.uid !== process.getuid() || stat.mode & 0o077)
      throw new Error('UNSAFE_PORTFOLIO_DIRECTORY');
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      try {
        await lstat(join(directory, 'portfolio.sqlite' + suffix));
      } catch (e) {
        if (errorCode(e) === 'ENOENT') continue;
        throw e;
      }
      throw new Error('PORTFOLIO_LEGACY_STORE_UNSUPPORTED');
    }
    let id: unknown;
    const idPath = join(directory, idFile);
    try {
      id = await readPrivatePortfolioJson(idPath);
    } catch (e) {
      if (errorCode(e) !== 'ENOENT') throw e;
      try {
        await publishImmutable(
          directory,
          idFile,
          JSON.stringify(randomBytes(32).toString('hex')) + '\n'
        );
      } catch (e) {
        if (errorCode(e) !== 'EEXIST') throw e;
      }
      id = await readPrivatePortfolioJson(idPath);
    }
    if (typeof id !== 'string' || !/^[0-9a-f]{64}$/.test(id))
      throw new Error('UNSAFE_PORTFOLIO_DIRECTORY');
    const scope = digest(['local-portfolio@1', directory, id]);
    return await runPostgresScopeTransaction(client, { scope }, async (tx) => {
      await tx.query(
        'INSERT INTO open_etf_local_portfolio.bindings(owner_id, workspace_id) VALUES($1,$2) ON CONFLICT(scope) DO NOTHING',
        [owner, workspace]
      );
      const binding = (
        await tx.query(
          'SELECT owner_id,workspace_id FROM open_etf_local_portfolio.bindings WHERE scope=$1',
          [scope]
        )
      ).rows[0];
      if (binding?.owner_id !== owner || binding?.workspace_id !== workspace)
        throw new Error('PORTFOLIO_SCOPE_MISMATCH');
      return work(tx);
    });
  } finally {
    await client.end().catch(() => {});
  }
}
